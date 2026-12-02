// Process designer: Rodney Willis
// Historical lifecycle fixtures exercise real exit-status composition runs.
// governs: none
import "./fixture-temp.mjs";
// governs: none
import { preTargetedCloseFixture } from "./legacy-close-fixture.mjs";
// governs: none
import { spawnSync } from "node:child_process";
// governs: none
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
// governs: none
import { join } from "node:path";
// governs: none
import { fileURLToPath } from "node:url";

// governs: none
export function fullRunReleaseFixture(root, args, now = null) {
  if (args[0] !== "release" || !["verify", "ready"].includes(args[1])) return args;
  const id = args[args.indexOf("--release") + 1];
  const path = join(root, ".gdd/releases", `${id}.json`);
  if (!existsSync(path) || args.includes("--full-run") || args.includes("--ci-run")) return args;
  const release = JSON.parse(readFileSync(path, "utf8"));
  if (release.goal_ids.some(goal => !["satisfied", "accepted"].includes(JSON.parse(readFileSync(join(root, ".gdd/goals", goal, "goal.json"), "utf8")).status))) return args;
  // Joining a release clears each member's prior landing. These lifecycle
  // fixtures begin after member landing at the new integration destination.
  for (const goal of release.goal_ids) preTargetedCloseFixture(root, ["next", "--goal", goal]);
  // Historical readiness fixtures start after landing; landing.test.mjs proves that gate.
  if (args[1] === "ready" && !release.landed_at) {
    release.landed_at = release.created_at;
    writeFileSync(path, JSON.stringify(release, null, 2) + "\n");
  }
  const git = (...argv) => {
    const result = spawnSync("git", ["-C", root, ...argv], { encoding: "utf8" });
    if (result.status !== 0) throw new Error(result.stderr);
    return result.stdout.trim();
  };
  git("init", "-q");
  if (args[1] === "ready" && (release.goal_ids.length !== 1 || release.composition_evidence?.length)) {
    // A landed historical release still needs a committed baseline on main.
    // Keep existing composition evidence current by leaving later HEADs alone.
    const head = spawnSync("git", ["-C", root, "rev-parse", "--verify", "HEAD"], { encoding: "utf8" });
    if (head.status !== 0) {
      git("symbolic-ref", "HEAD", "refs/heads/main");
      prepareReleaseSuite(root, args, git);
    }
    return args;
  }
  const cleanArgs = prepareReleaseSuite(root, args, git);
  if (args[1] === "verify") return cleanArgs;
  const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));
  const result = spawnSync(process.execPath, [controller, "--workspace", root, "--actor", "tester", "release", "verify", "--release", id,
    "--summary", "Fixture full suite observed", ...(now ? ["--now", now] : [])], { encoding: "utf8" });
  const answer = JSON.parse(result.stdout);
  if (!answer.ok) throw new Error(JSON.stringify(answer));
  return args;
}

// governs: none
function prepareReleaseSuite(root, args, git) {
  const verdict = args.includes("--verdict") ? args[args.indexOf("--verdict") + 1] : "pass";
  mkdirSync(join(root, "test"), { recursive: true });
  writeFileSync(join(root, "test/release-fixture.test.mjs"), "export {};\n");
  writeFileSync(join(root, ".gdd/tests.json"), JSON.stringify({ schema_version: "1.0", entries: [{ pattern: "test/**", command: "node -e 'process.exit(" + (verdict === "fail" ? 1 : 0) + ")' {files}", results: "exit" }] }));
  git("add", ".");
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "--allow-empty", "-qm", "release suite fixture");
  return args.filter((value, index) => value !== "--verdict" && args[index - 1] !== "--verdict");
}
