// Process designer: Rodney Willis
import { fixtureDir } from "./fixture-temp.mjs";
import { windowsGitBash, windowsPosixSh, windowsRealGit } from "./fakegit-fixture.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { writeAutonomyReport, writeReviewerStderr } from "../lib/close-gates.mjs";
import { declarationGrain, sameDeclarationText } from "../lib/narrowing.mjs";

function git(cwd, ...args) {
  const res = spawnSync("git", args, { cwd, encoding: "utf8" });
  assert.equal(res.status, 0, `${args.join(" ")}\n${res.stdout}\n${res.stderr}`);
  return res.stdout.trim();
}

// verifies: B-6dc34a72, B-e5cfcea3
test("declarationGrain(..., 'worktree') treats CRLF checkout as LF while reporting real declaration changes", () => {
  const root = realpathSync(fixtureDir("gdd-narrow-crlf-"));
  git(root, "init", "-q", "-b", "main");
  mkdirSync(join(root, "src"), { recursive: true });
  const target = join(root, "src/sample.mjs");
  const baseText = [
    "// governs: none",
    "export function unchanged() {",
    "  return 1;",
    "}",
    "",
    "// governs: none",
    "export function modified() {",
    "  return 2;",
    "}",
    "",
  ].join("\n");
  writeFileSync(target, baseText, "utf8");
  git(root, "add", "-A");
  git(root, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", "base");
  const baseSha = git(root, "rev-parse", "HEAD");

  // Rewrite working tree with CRLF line endings everywhere and edit only `modified`.
  const worktreeCrlf = baseText.replace("return 2;", "return 3;").replace(/\n/g, "\r\n");
  writeFileSync(target, worktreeCrlf, "utf8");

  const grain = declarationGrain(root, baseSha, "src/sample.mjs", "worktree");
  assert.equal(grain.grain, "declaration");
  assert.deepEqual(
    grain.changed.map((d) => d.name ?? d),
    ["function modified"],
    JSON.stringify(grain),
  );
});

// verifies: B-6dc34a72, B-e5cfcea3
test("sameDeclarationText treats CRLF as LF and leaves bare CR distinct", () => {
  assert.equal(sameDeclarationText("function a() {\n  return 1;\n}", "function a() {\r\n  return 1;\r\n}"), true);
  assert.equal(sameDeclarationText("function a() {\n  return 'x';\n}", "function a() {\r\n  return 'x\r';\r\n}"), false);
});

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));

// verifies: B-455ae5d0, B-9af66546, B-e5cfcea3
test("writeReviewerStderr, writeAutonomyReport, and gdd render emit forward-slash paths on every platform", () => {
  const root = fixtureDir("gdd-posix-paths-");
  const runGdd = (...args) => {
    const res = spawnSync(process.execPath, [controller, "--workspace", root, "--actor", "tester", ...args], { encoding: "utf8" });
    assert.equal(res.status, 0, `${args.join(" ")}\n${res.stdout}\n${res.stderr}`);
    return JSON.parse(res.stdout);
  };
  assert.equal(runGdd("init").ok, true);
  assert.equal(runGdd("idea", "capture", "--title", "Render probe", "--need", "Need forward slashes in render output", "--signal", "verified|logs|strong").ok, true);
  const defect = runGdd("behavior", "capture", "--statement", "Render emits forward slashes.", "--applies-to", "src.mjs", "--defect", "render slashes");
  assert.equal(runGdd("goal", "start", "--title", "Render check", "--outcome", "Forward slashes", "--success", "All paths use forward slashes", "--from-defect", defect.behavior_id, "--input-form", "none|render path separator test reads no external input").ok, true);
  const rendered = runGdd("render");
  assert.equal(rendered.ok, true, JSON.stringify(rendered));
  assert.ok(Array.isArray(rendered.written) && rendered.written.length >= 2, JSON.stringify(rendered.written));
  assert.ok(rendered.written.some((p) => p.endsWith("/goal.md")), JSON.stringify(rendered.written));
  assert.ok(rendered.written.some((p) => p.endsWith("/idea.md")), JSON.stringify(rendered.written));
  for (const writtenPath of rendered.written) assert.equal(writtenPath.includes("\\"), false, writtenPath);

  const goalId = "GOAL-2026-11-path-sep";
  mkdirSync(join(root, `.gdd/goals/${goalId}`), { recursive: true });
  writeFileSync(join(root, `.gdd/goals/${goalId}/goal.json`), JSON.stringify({
    schema_version: "1.0", id: goalId, title: "Path sep", outcome: "Forward slashes", status: "satisfied",
    authority: { autonomous: { id: "AUT-0001", at: "2026-11-26T00:00:00Z", granted_by: "Tester", plan: "p" } },
  }));
  writeFileSync(join(root, `.gdd/goals/${goalId}/graph.json`), JSON.stringify({ nodes: [], edges: [] }));
  writeFileSync(join(root, `.gdd/goals/${goalId}/events.jsonl`), "");
  const ctx = { workspace: root, now: "2026-11-26T00:00:00Z" };
  const stderrOut = writeReviewerStderr(ctx, goalId, "goal", "log");
  assert.equal(stderrOut.stderr_path, `.gdd/reviews/${goalId}/goal-2026-11-26T000000Z.stderr.log`);
  const rep = writeAutonomyReport(ctx, goalId);
  assert.equal(rep.path, `.gdd/goals/${goalId}/autonomy-report.md`);
});

// verifies: B-9eb0f797, B-6f8ed47f
test("windowsGitBash and windowsRealGit resolve real Git when a 0-byte git.exe shim precedes it and ProgramFiles is empty", (t) => {
  if (process.platform !== "win32") {
    assert.equal(windowsGitBash(), existsSync("/bin/bash") ? "/bin/bash" : "bash");
    assert.equal(windowsPosixSh(), "/bin/sh");
    assert.ok(windowsRealGit().length > 0);
    return;
  }
  const root = fixtureDir("gdd-shim-git-");
  const shim = join(root, "shims");
  const emptyPf = join(root, "empty-pf");
  mkdirSync(shim, { recursive: true });
  mkdirSync(emptyPf, { recursive: true });
  writeFileSync(join(shim, "git.exe"), "");
  const env = { ...process.env, PATH: `${shim};${process.env.PATH}`, ProgramFiles: emptyPf };
  const bash = windowsGitBash(env);
  const sh = windowsPosixSh(env);
  const realGit = windowsRealGit(env);
  assert.ok(statSync(bash).size > 0, bash);
  assert.ok(statSync(sh).size > 0, sh);
  assert.ok(statSync(realGit).size > 0, `expected non-shim git.exe, got ${realGit}`);
  assert.notEqual(realGit.toLowerCase(), join(shim, "git.exe").toLowerCase());
});
