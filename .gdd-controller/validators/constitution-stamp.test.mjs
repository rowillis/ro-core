// Process designer: Rodney Willis
// Each rendered instruction surface states which constitution it was rendered
// from, so a constitution edited after the fact shows up as its own kind of drift.
import { fixtureDir } from "./fixture-temp.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { renderSurfaces, surfaceDrift } from "../lib/surfaces.mjs";
import { fixtureControllerArgs } from "./session-fixture.mjs";

const processRoot = fileURLToPath(new URL("../", import.meta.url)).replace(/\/$/, "");
const INSTRUCTIONS = ["CLAUDE.md", "AGENTS.md", ".github/copilot-instructions.md"];
const STAMP_LINE = /^<!-- constitution: sha256:[0-9a-f]{64} -->$/m;

/** A repository holding a copy of this process tree, so its constitution can be edited. */
function repository(t) {
  const repo = fixtureDir("gdd-constitution-stamp-");
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  const tree = join(repo, ".gdd-controller");
  cpSync(processRoot, tree, { recursive: true, filter: (source) => !source.includes("node_modules") });
  const surfaces = (verb) => {
    const result = spawnSync(
      process.execPath,
      fixtureControllerArgs([join(tree, "gdd.mjs"), "--workspace", repo, "surfaces", verb]),
      { cwd: repo, encoding: "utf8" },
    );
    return { ...JSON.parse(result.stdout), status: result.status };
  };
  return { repo, tree, surfaces };
}

/** Every rendered surface written under a fresh root, with `edit` applied to CLAUDE.md. */
function written(t, edit = (text) => text) {
  const root = fixtureDir("gdd-constitution-surfaces-");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [path, content] of Object.entries(renderSurfaces(processRoot, root))) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), path === "CLAUDE.md" ? edit(content) : content);
  }
  return surfaceDrift(processRoot, root);
}

const staleDigest = `<!-- constitution: sha256:${"0".repeat(64)} -->`;
const replaceStamp = (text, line) => text.replace(STAMP_LINE, line);
const removeStamp = (text) => text.replace(/^<!-- constitution: .*\n/m, "");

// verifies: B-2a7c6476, B-2f2d2596
test("a build stamps each instruction surface, a constitution edit reads as constitution_stale and fails the check, and a rebuild clears it", (t) => {
  const { repo, tree, surfaces } = repository(t);
  assert.equal(surfaces("build").ok, true);
  const constitution = readFileSync(join(tree, "constitution.md"), "utf8");
  const digest = createHash("sha256").update(constitution.replace(/\r\n/g, "\n")).digest("hex");
  for (const path of INSTRUCTIONS) {
    const lines = readFileSync(join(repo, path), "utf8").split("\n");
    assert.deepEqual(lines.filter((line) => line.startsWith("<!-- constitution:")), [`<!-- constitution: sha256:${digest} -->`], path);
  }
  const clean = surfaces("check");
  assert.equal(clean.ok, true, JSON.stringify(clean.drift));
  assert.equal(clean.status, 0);

  writeFileSync(join(tree, "constitution.md"), `${constitution}\nA ratified rule added after the fact.\n`);
  const drifted = surfaces("check");
  assert.equal(drifted.ok, false);
  assert.equal(drifted.status, 1);
  assert.equal(drifted.code, "surfaces_stale");
  assert.deepEqual(
    drifted.drift.sort((left, right) => left.path.localeCompare(right.path)),
    [...INSTRUCTIONS].sort((left, right) => left.localeCompare(right)).map((path) => ({ path, reason: "constitution_stale" })),
  );

  assert.deepEqual([...surfaces("build").changed].sort(), [...INSTRUCTIONS].sort());
  const rebuilt = surfaces("check");
  assert.equal(rebuilt.ok, true, JSON.stringify(rebuilt.drift));
  assert.equal(rebuilt.status, 0);
});

// verifies: B-2a7c6476
test("only instruction surfaces carry a stamp", () => {
  for (const [path, content] of Object.entries(renderSurfaces(processRoot))) {
    assert.equal(STAMP_LINE.test(content), INSTRUCTIONS.includes(path), path);
  }
});

// verifies: B-2a7c6476
test("the stamp does not depend on the constitution's line endings", (t) => {
  const { tree } = repository(t);
  const path = join(tree, "constitution.md");
  const expected = renderSurfaces(tree)["CLAUDE.md"];
  writeFileSync(path, readFileSync(path, "utf8").replace(/\r?\n/g, "\r\n"));
  assert.equal(renderSurfaces(tree)["CLAUDE.md"], expected);
});

// verifies: B-2f2d2596
test("a changed body reads as stale whatever the stamp says", (t) => {
  assert.deepEqual(written(t, (text) => `${text}A hand-written line.\n`), [{ path: "CLAUDE.md", reason: "stale" }]);
  assert.deepEqual(
    written(t, (text) => replaceStamp(`${text}A hand-written line.\n`, staleDigest)),
    [{ path: "CLAUDE.md", reason: "stale" }],
  );
  assert.deepEqual(written(t, (text) => removeStamp(`${text}A hand-written line.\n`)), [{ path: "CLAUDE.md", reason: "stale" }]);
});

// verifies: B-2f2d2596
test("only the stamp differing reads as constitution_stale, and a CRLF surface is not drift", (t) => {
  assert.deepEqual(written(t, (text) => replaceStamp(text, staleDigest)), [{ path: "CLAUDE.md", reason: "constitution_stale" }]);
  assert.deepEqual(written(t, (text) => text.replace(/\n/g, "\r\n")), []);
});

// verifies: B-2f2d2596
test("an absent stamp, and any stamp line that is not the exact form, reads as constitution_unstamped", (t) => {
  // A surface rendered before stamps existed is this same text with no stamp.
  assert.deepEqual(written(t, removeStamp), [{ path: "CLAUDE.md", reason: "constitution_unstamped" }]);
  const hex = "a".repeat(64);
  for (const unrecognized of [
    "<!-- constitution: sha256:abc123 -->",
    `<!-- constitution: sha256:${"A".repeat(64)} -->`,
    `<!-- constitution: md5:${hex} -->`,
    `<!-- constitution: sha256:${hex} --> trailing`,
    `<!-- constitution: ${hex} -->`,
    "<!-- constitution: -->",
    `${staleDigest}\n${staleDigest}`,
  ]) {
    assert.deepEqual(
      written(t, (text) => replaceStamp(text, unrecognized)),
      [{ path: "CLAUDE.md", reason: "constitution_unstamped" }],
      unrecognized,
    );
  }
});

// verifies: none -- Checks that the agent instructions and command docs name the drift reason codes; no behavior states that documentation.
test("agents are told what the drift reports and reasons mean", () => {
  const read = (path) => readFileSync(join(processRoot, path), "utf8");
  const instructions = read("interfaces/instructions.md");
  const planRules = read("interfaces/commands/ro-plan.md");
  for (const word of ["constitution_stale", "constitution_unstamped"]) {
    assert.match(instructions, new RegExp(`\`${word}\``), word);
  }
  for (const word of ["plan_changed_after_emission", "plan_unavailable"]) {
    assert.match(planRules, new RegExp(`\`${word}\``), word);
  }
  for (const word of ["plan_changed_after_emission", "plan_unavailable"]) {
    assert.match(read("controller/close-procedure.md"), new RegExp(`\`${word}: \\{`), `controller/close-procedure.md: ${word}`);
  }
});

// verifies: B-2f2d2596
test("the current stamp in the wrong place is not left unreported", (t) => {
  const moved = (text) => {
    const stamp = STAMP_LINE.exec(text)[0];
    return `${stamp}\n${removeStamp(text)}`;
  };
  assert.deepEqual(written(t, moved), [{ path: "CLAUDE.md", reason: "stale" }]);
});

// verifies: B-2a7c6476
test("a process tree with no constitution renders no stamp, and a stamp on disk there is stale", (t) => {
  const root = fixtureDir("gdd-no-constitution-");
  const install = fixtureDir("gdd-no-constitution-install-");
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
    rmSync(install, { recursive: true, force: true });
  });
  mkdirSync(join(root, "interfaces/commands"), { recursive: true });
  writeFileSync(join(root, "interfaces/instructions.md"), "Commands live in {{COMMAND_SURFACE}}.\n");
  const files = renderSurfaces(root);
  assert.equal(STAMP_LINE.test(files["CLAUDE.md"]), false);
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(install, path)), { recursive: true });
    writeFileSync(join(install, path), path === "CLAUDE.md" ? `${content}${staleDigest}\n` : content);
  }
  assert.deepEqual(surfaceDrift(root, install), [{ path: "CLAUDE.md", reason: "stale" }]);
});
