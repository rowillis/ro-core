// Process designer: Rodney Willis
//
// A certification holds across commits that change only `.gdd/` records or
// whole-line `governs:`/`verifies:` comments in JavaScript and TypeScript
// files (GOAL-2026-11-efficiency-and-autonomy-certification, SC-0003/SC-0004).
import { differsOnlyByAnchorLines, splitDeclarations } from "../lib/declarations.mjs";
import { certificationHeadStanding, certificationKeeping } from "../lib/audit.mjs";
import { fixtureDir } from "./fixture-temp.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

const base = "export function a() {\n  return 1;\n}\n";

// verifies: B-a744a67d
test("anchor-only differences are recognized in JavaScript and TypeScript", () => {
  const anchored = "// governs: B-a744a67d\n" + base;
  assert.equal(differsOnlyByAnchorLines("x.mjs", base, anchored), true);
  assert.equal(differsOnlyByAnchorLines("x.js", anchored, base), true);
  // A runtime that cannot strip types cannot read a TypeScript file, so it refuses rather than guesses.
  const readsTypeScript = splitDeclarations(base, "x.ts").ok;
  assert.equal(differsOnlyByAnchorLines("x.ts", base, "// governs: none\n" + base), readsTypeScript);
  assert.equal(differsOnlyByAnchorLines("x.test.mjs", base, "  // verifies: B-a744a67d\n" + base), true);
  assert.equal(differsOnlyByAnchorLines("x.mjs", "// governs: none\n" + base, anchored), true);
});

// verifies: B-a744a67d
test("anything beyond whole anchor lines is not an anchor-only difference", () => {
  const anchored = "// governs: B-a744a67d\n" + base;
  const cases = {
    "a change on the anchor's own line": ["x.mjs", anchored, "// governs: B-a744a67d, B-00000000\n" + base + "\n"],
    "an anchor at the end of a line of code": ["x.mjs", base, base.replace("return 1;", "return 1; // governs: none")],
    "a moved line break": ["x.mjs", base, "export function a() { return 1;\n}\n"],
    "a code change beside an anchor": ["x.mjs", base, "// governs: none\n" + base.replace("1", "2")],
    "a .tsx file": ["x.tsx", base, "// governs: none\n" + base],
    "a file of another type": ["x.py", base, "// governs: none\n" + base],
    "a file the lexer cannot read": ["x.mjs", "const a = `\n", "// governs: none\nconst a = `\n"],
    "an added file": ["x.mjs", null, base],
    "a deleted file": ["x.mjs", base, null],
    "anchor text inside a template": ["x.mjs", "const t = `\n`;\n", "const t = `\n// governs: none\n`;\n"],
  };
  for (const [name, [path, before, after]] of Object.entries(cases)) {
    assert.equal(differsOnlyByAnchorLines(path, before, after), false, name);
  }
});

function git(root, ...args) {
  const result = spawnSync("git", ["-C", root, "-c", "user.email=t@t", "-c", "user.name=t", ...args], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

function commit(root, files) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "c");
  return git(root, "rev-parse", "HEAD");
}

// verifies: B-a744a67d
test("a certified head holds across .gdd records and anchor comments and not across other changes", () => {
  const root = fixtureDir("gdd-cert-anchor-");
  git(root, "init", "-q");
  const certified = commit(root, { "src/a.mjs": base });
  const goalId = "GOAL-2026-11-x";
  const graph = { nodes: [{ id: "EV-1", type: "evidence", status: "verified", attributes: { kind: "certification", verdict: "pass", subject_id: goalId, manual: true, manual_head_commit: certified } }] };
  const standing = () => certificationHeadStanding(root, graph, [], goalId);
  commit(root, { ".gdd/x.json": "{}", "src/a.mjs": "// governs: none\n" + base });
  assert.equal(standing().mismatch, undefined);
  assert.ok(standing().advanced.includes("src/a.mjs"));
  commit(root, { "src/a.mjs": "// governs: none\n" + base.replace("1", "2") });
  assert.equal(standing().mismatch.certified_head, certified);
});

// verifies: B-a744a67d
test("certification standing names which commits keep it and which paths broke it", () => {
  const root = fixtureDir("gdd-cert-keeping-");
  git(root, "init", "-q");
  const certified = commit(root, { "src/a.mjs": base });
  const goalId = "GOAL-2026-11-x";
  const evidence = (extra) => ({ id: "EV-1", type: "evidence", status: "verified", attributes: { kind: "certification", verdict: "pass", subject_id: goalId, manual: true, ...extra } });
  const keeping = (node) => certificationKeeping(root, { nodes: [node] }, [], goalId);
  assert.equal(certificationKeeping(root, { nodes: [] }, [], goalId), null);
  assert.equal(keeping(evidence({ manual_head_commit: certified })).standing, "holds");
  commit(root, { ".gdd/x.json": "{}", "src/a.mjs": "// governs: none\n" + base });
  const held = keeping(evidence({ manual_head_commit: certified }));
  assert.equal(held.standing, "holds");
  assert.match(held.keeps, /governs:/);
  commit(root, { "src/a.mjs": "// governs: none\n" + base.replace("1", "2"), "src/b.mjs": "// governs: none\n" });
  const stale = keeping(evidence({ manual_head_commit: certified }));
  assert.equal(stale.standing, "stale");
  assert.equal(stale.certified_head, certified);
  assert.deepEqual(stale.changed_paths, ["src/a.mjs", "src/b.mjs"]);
  // Evidence that names no head cannot be compared: it is reported, not guessed at.
  assert.equal(keeping(evidence({})).standing, "unbound");
});

// verifies: B-a744a67d
test("a commit changing only non-UTF-8 bytes does not keep a certification", () => {
  const root = fixtureDir("gdd-cert-bytes-");
  git(root, "init", "-q");
  const withByte = (b) => Buffer.concat([Buffer.from("export const s = \""), Buffer.from([b]), Buffer.from("\";\n")]);
  const certified = commit(root, { "src/a.mjs": withByte(0xe9) });
  const goalId = "GOAL-2026-11-x";
  const graph = { nodes: [{ id: "EV-1", type: "evidence", status: "verified", attributes: { kind: "certification", verdict: "pass", subject_id: goalId, manual: true, manual_head_commit: certified } }] };
  commit(root, { "src/a.mjs": withByte(0xe8) });
  assert.equal(certificationHeadStanding(root, graph, [], goalId).mismatch.certified_head, certified);
});

// verifies: B-a744a67d
test("re-encoding UTF-8 as Latin-1 or adding a BOM does not keep a certification", () => {
  const goalId = "GOAL-2026-11-x";
  const standing = (name, before, after) => {
    const root = fixtureDir(name);
    git(root, "init", "-q");
    const certified = commit(root, { "src/a.mjs": before });
    const graph = { nodes: [{ id: "EV-1", type: "evidence", status: "verified", attributes: { kind: "certification", verdict: "pass", subject_id: goalId, manual: true, manual_head_commit: certified } }] };
    commit(root, { "src/a.mjs": after });
    return { certified, result: certificationHeadStanding(root, graph, [], goalId) };
  };
  const utf8 = Buffer.from("export const s = \"é\";\n", "utf8");
  const latin1 = Buffer.from("export const s = \"é\";\n", "latin1");
  const reencoded = standing("gdd-cert-latin1-", utf8, latin1);
  assert.equal(reencoded.result.mismatch.certified_head, reencoded.certified);
  const bom = standing("gdd-cert-bom-", utf8, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), utf8]));
  assert.equal(bom.result.mismatch.certified_head, bom.certified);
});
