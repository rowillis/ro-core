// Process designer: Rodney Willis
// Building controller references for many goals must not reread every stored
// idea once per goal (B-f97cdf12).
import { fixtureDir } from "./fixture-temp.mjs";
import { createFakeGit } from "./fakegit-fixture.mjs";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));
const IDEAS = 3;
const GOALS = 3;

/** A ref-mode clone of a bare "origin", with git identity set. */
function refWorkspace() {
  const root = fixtureDir("gdd-render-ideas-");
  const remote = join(root, "remote.git");
  const workspace = join(root, "ws");
  execFileSync("git", ["init", "--quiet", "--bare", remote], { stdio: "pipe" });
  execFileSync("git", ["clone", "--quiet", remote, workspace], { stdio: "pipe" });
  execFileSync("git", ["-C", workspace, "config", "user.email", "tester@example.com"], { stdio: "pipe" });
  execFileSync("git", ["-C", workspace, "config", "user.name", "tester"], { stdio: "pipe" });
  mkdirSync(join(workspace, ".gdd"), { recursive: true });
  writeFileSync(join(workspace, ".gdd/storage.json"), JSON.stringify({ mode: "ref", remote: "origin" }));
  return { root, workspace };
}

function gdd(workspace, args, env = process.env) {
  const run = spawnSync(process.execPath, [controller, "--workspace", workspace, "--actor", "tester", "--now", "2026-10-29T10:00:00Z", ...args, "--json"], { encoding: "utf8", env });
  assert.ok(run.stdout, `no output from: ${args.join(" ")}\n${run.stderr}`);
  const answer = JSON.parse(run.stdout);
  assert.equal(answer.ok, true, JSON.stringify(answer));
  return answer;
}

function seed(workspace) {
  gdd(workspace, ["init"]);
  const ideas = [];
  for (let i = 0; i < IDEAS; i++) ideas.push(gdd(workspace, ["idea", "capture", "--title", `stored idea ${i}`, "--need", `need ${i}`]).idea_id);
  for (let i = 0; i < GOALS; i++) {
    const behavior = gdd(workspace, ["behavior", "capture", "--statement", `Synthetic defect ${i}`, "--applies-to", "fixture.mjs", "--defect", "Synthetic undesired behavior"]);
    gdd(workspace, ["goal", "start", "--title", `Goal ${i}`, "--slug", `goal-${i}`, "--outcome", "People read progress", "--success", "Labels resolve", "--risk", "lightweight", "--from-defect", behavior.behavior_id, "--input-form", "none|Synthetic fixture has no product inputs"]);
  }
  return ideas;
}

/** Run `gdd render` through a git wrapper that logs every invocation's argv. */
function tracedRender(root, workspace) {
  const bin = join(root, "bin");
  const log = join(root, "git.log");
  mkdirSync(bin, { recursive: true });
  writeFileSync(log, "");
  const fake = createFakeGit(`printf '%s\\n' "$*" >> "${log.replace(/\\/g, "/")}"`, { root, bin });
  gdd(workspace, ["render"], fake.env);
  return readFileSync(log, "utf8").split(/\r?\n/).filter(Boolean);
}

// verifies: B-f97cdf12
test("render reads each ref-backed idea's files at most once, not once per goal", () => {
  const { root, workspace } = refWorkspace();
  seed(workspace);
  const calls = tracedRender(root, workspace);
  const ideaJsonReads = calls.filter((line) => /\bshow \S+:idea\.json$/.test(line)).length;
  const eventReads = calls.filter((line) => /\bshow \S+:events\.jsonl$/.test(line)).length;
  assert.ok(ideaJsonReads <= IDEAS, `idea.json read ${ideaJsonReads} times for ${IDEAS} ideas and ${GOALS} goals (N x M = ${IDEAS * GOALS})`);
  assert.ok(eventReads <= IDEAS, `events.jsonl read ${eventReads} times for ${IDEAS} ideas and ${GOALS} goals`);
});

// verifies: B-f97cdf12
test("an idea ref that moves within one process is read again at its new commit", async () => {
  const { workspace } = refWorkspace();
  const [first] = seed(workspace);
  const { readIdeasLocal } = await import("../lib/ideastore.mjs");
  assert.equal(typeof readIdeasLocal, "function", "readIdeasLocal is not exported");
  const before = readIdeasLocal(workspace).find((row) => row.id === first);
  assert.deepEqual(before.read.idea.tags ?? [], []);
  gdd(workspace, ["idea", "refine", "--idea", first, "--tag", "moved"]);
  const after = readIdeasLocal(workspace).find((row) => row.id === first);
  assert.deepEqual(after.read.idea.tags, ["moved"]);
  assert.notEqual(after.read.base, before.read.base);
  // A caller that edits what it was handed does not edit what the next caller reads.
  after.read.idea.tags.push("local edit");
  assert.deepEqual(readIdeasLocal(workspace).find((row) => row.id === first).read.idea.tags, ["moved"]);
});
