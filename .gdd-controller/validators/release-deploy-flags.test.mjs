// Process designer: Rodney Willis
//
// `release deploy` refuses deployment_evidence_missing while a grouped goal
// lacks current deployment evidence, and clears it with --record-deployment
// and --reference. The release skill showed `release deploy --release
// --approved-by --actor`, the help line named neither flag and the refusal
// did not say what clears it, so an agent following the skill was refused
// and had to read the controller source to learn why.
import { fixtureDir } from "./fixture-temp.mjs";
import { preTargetedCloseFixture } from "./legacy-close-fixture.mjs";
import { fullRunReleaseFixture } from "./legacy-release-fixture.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

delete process.env.GDD_CERTIFICATION_CONFIG;

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));
const skillPath = fileURLToPath(new URL("../interfaces/commands/ro-run.md", import.meta.url));
const FLAGS = ["--record-deployment", "--reference"];

function gdd(root, args) {
  preTargetedCloseFixture(root, args);
  args = fullRunReleaseFixture(root, args);
  const result = spawnSync(process.execPath, [controller, "--workspace", root, ...args],
    { encoding: "utf8", maxBuffer: 20 * 1024 * 1024, env: { ...process.env, GDD_GATES_RUNNING: "1" } });
  assert.ok(result.stdout, `no output from: ${args.join(" ")}\n${result.stderr}`);
  const answer = JSON.parse(result.stdout);
  preTargetedCloseFixture(root, args, answer);
  return answer;
}

function ok(root, args) {
  const result = gdd(root, [...args, "--actor", "tester"]);
  assert.equal(result.ok, true, JSON.stringify(result));
  return result;
}

/** A ready single-goal release whose goal has no deployment evidence. */
function readyRelease() {
  const root = fixtureDir("gdd-release-deploy-flags-");
  spawnSync("git", ["-C", root, "init", "--quiet", "--initial-branch=main"]);
  ok(root, ["init"]);
  const defect = ok(root, ["behavior", "capture", "--statement", "Fixture behaviour for a --from-defect root.",
    "--applies-to", "test/fixture.ts", "--defect", "fixture defect"]).behavior_id;
  const goalId = ok(root, ["goal", "start", "--title", "Ship the rate limiter",
    "--outcome", "Abusive traffic is rejected without harming legitimate clients",
    "--success", "abusive clients receive 429 within three requests", "--constraint", "no new external dependency",
    "--from-defect", defect, "--input-form", "none|controller fixtures create goals only to drive other commands",
    "--now", "2026-08-04T09:00:00Z"]).goal_id;
  for (const subject of ["SC-0001", "CON-0001"]) {
    ok(root, ["evidence", "record", "--goal", goalId, "--subject", subject, "--kind", "test", "--verdict", "pass", "--summary", "observed"]);
  }
  ok(root, ["behavior", "amend", "--behavior", defect, "--resolves-defect"]);
  const goal = JSON.parse(readFileSync(join(root, `.gdd/goals/${goalId}/goal.json`), "utf8"));
  if (goal.certification_required) {
    ok(root, ["evidence", "record", "--goal", goalId, "--subject", goalId, "--kind", "certification", "--verdict", "pass",
      "--producer", "opus/reasoning", "--certifier", "a person", "--manual", "--approved-by", "Rodney Willis", "--basis", "verified",
      "--summary", "certified for fixture purposes"]);
  }
  ok(root, ["goal", "close", "--goal", goalId]);
  const releaseId = ok(root, ["release", "create", "--name", "Deploy flags probe", "--goal", goalId]).release_id;
  ok(root, ["release", "ready", "--release", releaseId]);
  return { root, goalId, releaseId };
}

/** The release skill's `release deploy` line, as words with its placeholders filled in. */
function documentedDeploy(releaseId) {
  const line = readFileSync(skillPath, "utf8").split("\n").map((text) => text.trim()).find((text) => text.startsWith("./gdd release deploy"));
  assert.ok(line, "ro-run.md shows no release deploy command");
  return [...line.matchAll(/"[^"]*"|\S+/g)].map((match) => match[0].replace(/^"|"$/g, "")).slice(1)
    .map((word) => word === "<release-id>" ? releaseId : /^<.*>$/.test(word) ? `fixture ${word.slice(1, -1)}` : word);
}

// verifies: B-f959e8e7
test("the release skill and the help show release deploy with --record-deployment and --reference", () => {
  const words = documentedDeploy("REL-x");
  for (const flag of FLAGS) assert.ok(words.includes(flag), `ro-run.md's release deploy omits ${flag}`);
  assert.ok(words[words.indexOf("--reference") + 1] && !words[words.indexOf("--reference") + 1].startsWith("--"));

  const helpAll = spawnSync(process.execPath, [controller, "help", "--all"], { encoding: "utf8" }).stdout;
  const line = helpAll.split("\n").find((text) => text.trim().startsWith("release deploy "));
  assert.ok(line, "help --all has no release deploy line");
  for (const flag of [...FLAGS, "--approved-by"]) assert.ok(line.includes(flag), `help --all's release deploy line omits ${flag}`);

  const usage = spawnSync(process.execPath, [controller, "release", "deploy", "--help"], { encoding: "utf8" }).stdout;
  assert.match(usage, /^Usage: gdd release deploy\n/);
  const collapsed = usage.replace(/\s+/g, " ");
  for (const flag of [...FLAGS, "--approved-by"]) assert.ok(collapsed.includes(flag), `release deploy --help omits ${flag}`);
  assert.match(collapsed, /release deploy --release --approved-by --record-deployment --reference/);
});

// verifies: B-f959e8e7
test("release deploy refusals name --record-deployment and --reference, and the documented form deploys", () => {
  const { root, goalId, releaseId } = readyRelease();
  const graph = () => readFileSync(join(root, ".gdd/goals", goalId, "graph.json"), "utf8");
  const before = graph();
  const words = documentedDeploy(releaseId);

  // The documented form without the two flags is the form the skill used to show.
  const bare = words.filter((word, index) => word !== "--record-deployment" && word !== "--reference" && words[index - 1] !== "--reference");
  const missing = gdd(root, bare);
  assert.equal(missing.code, "deployment_evidence_missing");
  for (const flag of FLAGS) assert.ok(missing.message.includes(flag), `refusal omits ${flag}: ${missing.message}`);
  assert.ok(missing.message.includes(goalId));
  assert.deepEqual(missing.details.goal_ids, [goalId]);
  assert.deepEqual(missing.details.required_flags, FLAGS);
  assert.equal(graph(), before);

  const unreferenced = gdd(root, bare.concat("--record-deployment"));
  assert.equal(unreferenced.code, "missing_argument");
  assert.ok(unreferenced.message.includes("--reference"), unreferenced.message);
  assert.equal(graph(), before);

  const deployed = gdd(root, words);
  assert.equal(deployed.ok, true, JSON.stringify(deployed));
  const release = JSON.parse(readFileSync(join(root, ".gdd/releases", `${releaseId}.json`), "utf8"));
  assert.equal(release.status, "deployed");
  const reference = words[words.indexOf("--reference") + 1];
  assert.ok(JSON.parse(graph()).nodes.some((node) => node.attributes?.kind === "deployment"
    && node.attributes.references?.includes(reference)));
});
