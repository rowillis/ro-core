// Process designer: Rodney Willis
// The controller decides the same thing on macOS, Linux and Windows. Windows
// paths are exercised through `path.win32`, which every platform ships, and a
// CRLF checkout by writing the file with CRLF endings.
import { fixtureDir } from "./fixture-temp.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, posix, win32 } from "node:path";
import { fileURLToPath } from "node:url";
import { escapesRoot, lf, posixRelative, slashPath, withinRoot } from "../lib/core.mjs";
import { grantPathFor } from "../lib/grant.mjs";
import { extractDefinitions } from "../lib/survey.mjs";
import { renderSurfaces, surfaceOrphans } from "../lib/surfaces.mjs";

const processRoot = fileURLToPath(new URL("../", import.meta.url));

// verifies: B-e5cfcea3
test("a Windows relative path is reported with forward slashes", () => {
  assert.equal(posixRelative("C:\\repo", "C:\\repo\\.gdd\\goals\\G\\events.jsonl", win32), ".gdd/goals/G/events.jsonl");
  assert.equal(posixRelative("/repo", "/repo/.gdd/goals/G/events.jsonl", posix), ".gdd/goals/G/events.jsonl");
  assert.equal(posixRelative("C:\\repo", "C:\\repo", win32), "");
});

// verifies: B-e5cfcea3
test("leaving the root is recognised under either separator, and an absolute answer is outside", () => {
  for (const rel of ["..", "../x", "..\\x", "/abs"]) assert.ok(escapesRoot(rel), rel);
  for (const rel of ["x", "..dotted/file", "..dotted\\file", ""]) assert.ok(!escapesRoot(rel), rel);
});

// verifies: B-e5cfcea3
test("plan and archive containment follow the platform's path rules", () => {
  const plans = "C:\\repo\\.gdd\\plans";
  assert.ok(withinRoot(plans, "C:\\repo\\.gdd\\plans\\2026-10-x.md", win32));
  assert.ok(!withinRoot(plans, "C:\\repo\\.gdd\\plans-other\\x.md", win32));
  assert.ok(!withinRoot(plans, "C:\\repo\\x.md", win32));
});

// verifies: B-e5cfcea3
test("Windows and git spellings of one path compare equal once slashed", () => {
  assert.equal(slashPath("C:\\repo\\sub", "\\"), "C:/repo/sub");
  assert.equal(slashPath("/repo/odd\\name", "/"), "/repo/odd\\name", "a backslash is a filename character on POSIX");
});

// verifies: B-e5cfcea3
test("CRLF text reads as its LF form, and a bare CR is left alone", () => {
  assert.equal(lf("a\r\nb\r\n"), "a\nb\n");
  assert.equal(lf("a\rb"), "a\rb");
});

// verifies: B-e5cfcea3
test("a plan's ready grant sits beside it under the plan's own base name", () => {
  const plan = join("/repo", ".gdd", "plans", "2026-10-x.md");
  assert.equal(grantPathFor(plan), join("/repo", ".gdd", "plans", "2026-10-x.ready.json"));
});

// verifies: B-e5cfcea3
test("the survey reads node kinds from a CRLF checkout of transitions.mjs", (t) => {
  const root = fixtureDir("gdd-portability-");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "lib"));
  const source = readFileSync(join(processRoot, "lib/transitions.mjs"), "utf8");
  writeFileSync(join(root, "lib/transitions.mjs"), lf(source).replace(/\n/g, "\r\n"));
  const expected = extractDefinitions(processRoot).node_types_declared;
  assert.ok(expected?.length);
  assert.deepEqual(extractDefinitions(root).node_types_declared, expected);
});

// verifies: B-e5cfcea3
test("a nested rendered surface is matched by its forward-slash key, not reported as an orphan", (t) => {
  const root = fixtureDir("gdd-portability-orphans-");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, ".gdd-source.json"), "{}\n");
  const nested = Object.entries(renderSurfaces(processRoot)).filter(([path]) => /\/[^/]+\/SKILL\.md$/.test(path));
  assert.ok(nested.length);
  for (const [path, content] of nested) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  assert.deepEqual(surfaceOrphans(processRoot, root), []);
});
