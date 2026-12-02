// Process designer: Rodney Willis
// The controller refuses to run below its Node.js floor. The comparison is
// exercised directly as a pure function (no need to actually run an old
// Node to prove it refuses one), and a normal spawn of gdd.mjs on whatever
// Node is running this suite proves the floor does not lock out a supported
// version.
//
// The floor check only protects a runtime that can link gdd.mjs's own module
// graph in the first place: a static *named* import of an export a builtin
// does not yet have (node:module's stripTypeScriptTypes, added after the
// floor) fails while modules are linking, before assertSupportedNode ever
// runs, and surfaces a raw SyntaxError instead of the controller's refusal.
// The tests below assert structurally, without an old Node to run, that
// nothing in gdd.mjs's static import graph can do that: declarations.mjs
// takes node:module as a namespace import, and gdd.mjs's own first statement
// in main() is the floor check.
import { fixtureDir } from "./fixture-temp.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import test from "node:test";

import { MIN_NODE_VERSION, nodeVersionAtLeast } from "../lib/core.mjs";
import { fileURLToPath } from "node:url";

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));
const declarationsPath = fileURLToPath(new URL("../lib/declarations.mjs", import.meta.url));

// verifies: B-3cda2741
test("the controller's Node floor is 22.13", () => {
  assert.deepEqual(MIN_NODE_VERSION, [22, 13, 0]);
});

// verifies: B-3cda2741
test("nodeVersionAtLeast refuses every version below the floor", () => {
  for (const version of ["20.0.0", "20.18.1", "21.7.3", "22.0.0", "22.12.0", "22.12.9"]) {
    assert.equal(nodeVersionAtLeast(version, MIN_NODE_VERSION), false, version);
  }
});

// verifies: B-3cda2741
test("nodeVersionAtLeast accepts the floor and every version above it", () => {
  for (const version of ["22.13.0", "22.13.1", "22.14.0", "23.0.0", "24.0.0"]) {
    assert.equal(nodeVersionAtLeast(version, MIN_NODE_VERSION), true, version);
  }
});

// verifies: B-3cda2741
test("nodeVersionAtLeast compares numerically, not lexically", () => {
  // A string compare would put "22.9" ahead of "22.13" because "9" > "1".
  assert.equal(nodeVersionAtLeast("22.9.0", MIN_NODE_VERSION), false);
  assert.equal(nodeVersionAtLeast("22.100.0", MIN_NODE_VERSION), true);
});

// verifies: B-3cda2741
test("a normal run on the Node running this suite is not refused as unsupported", () => {
  const workspace = fixtureDir("gdd-node-floor-");
  const result = spawnSync(process.execPath, [controller, "init", "--workspace", workspace], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.ok, true);
});

// verifies: B-3cda2741
test("declarations.mjs takes node:module as a namespace import, never a named stripTypeScriptTypes import", () => {
  const source = readFileSync(declarationsPath, "utf8");
  // A named import of an export a builtin does not yet have fails while the
  // module graph links, before gdd.mjs's own floor check ever runs -- so this
  // must never come back, no matter how the import is spelled or reordered.
  assert.doesNotMatch(source, /import\s*\{[^}]*\bstripTypeScriptTypes\b[^}]*\}\s*from\s*["']node:module["']/);
  assert.match(source, /import \* as nodeModule from ["']node:module["']/);
});

// verifies: B-3cda2741
test("gdd.mjs's static import graph takes no named import of stripTypeScriptTypes", () => {
  // Traverse every static relative .mjs import reachable from gdd.mjs
  // (commands/*.mjs and lib/*.mjs) and assert none names stripTypeScriptTypes
  // in a named import. This is the structural proxy for "an old runtime sees
  // the controller's own refusal, not a linking error": there is no old Node
  // installed here to run gdd.mjs on and observe it.
  const visited = new Set();
  const queue = [resolve(controller)];
  while (queue.length) {
    const file = queue.pop();
    if (visited.has(file)) continue;
    visited.add(file);
    const source = readFileSync(file, "utf8");
    assert.doesNotMatch(
      source,
      /import\s*\{[^}]*\bstripTypeScriptTypes\b[^}]*\}\s*from\s*["']node:module["']/,
      file,
    );
    const specifiers = [
      ...[...source.matchAll(/\bfrom\s*["'](\.[^"']+\.mjs)["']/g)].map((m) => m[1]),
      ...[...source.matchAll(/^\s*import\s*["'](\.[^"']+\.mjs)["']/gm)].map((m) => m[1]),
    ];
    for (const spec of specifiers) {
      queue.push(resolve(dirname(file), spec));
    }
  }
  assert.ok(visited.has(resolve(declarationsPath)), "expected gdd.mjs static import graph to reach lib/declarations.mjs");
});

// verifies: B-3cda2741
test("assertSupportedNode is the first statement main() runs", () => {
  // Read-only: proves the floor check still runs before any command logic,
  // without editing gdd.mjs (another change is in flight against it).
  const source = readFileSync(controller, "utf8");
  const match = source.match(/\r?\n(?:async )?function main\(\) \{\r?\n( +)([^\r\n]+)\r?\n/);
  assert.ok(match, "expected to find [async ]function main() { ... } in gdd.mjs");
  assert.equal(match[2].trim(), "assertSupportedNode();");
});

// verifies: B-3cda2741
test("stripTypeScript documents and guards a missing stripTypeScriptTypes as a loud failure, not silent JS fallback", () => {
  // There is no old Node installed here to actually run stripTypeScript
  // against a runtime missing the export -- node:module is a real builtin,
  // not something this suite can proxy out from under a namespace import.
  // What is provable without one: the call-time guard exists (reads the
  // function off the namespace, checks it before calling it) and returns a
  // named failure reason rather than falling through to treat the text as
  // already-plain JavaScript.
  const source = readFileSync(declarationsPath, "utf8");
  assert.match(source, /const stripTypeScriptTypes = nodeModule\.stripTypeScriptTypes;/);
  assert.match(source, /typeof stripTypeScriptTypes !== "function"/);
  assert.match(source, /reason: "typescript_stripper_unavailable"/);
});
