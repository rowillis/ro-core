// Process designer: Rodney Willis
// commitFixtureProduct commits product paths before a historical close. The
// commit has to succeed on a machine with no git identity. Hosted runners
// have none, and a global identity on a developer machine hides that.
import { fixtureDir } from "./fixture-temp.mjs";
import { preTargetedCloseFixture } from "./legacy-close-fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const IDENTITY_KEYS = [
  "EMAIL",
  "GIT_AUTHOR_DATE",
  "GIT_AUTHOR_EMAIL",
  "GIT_AUTHOR_NAME",
  "GIT_COMMITTER_DATE",
  "GIT_COMMITTER_EMAIL",
  "GIT_COMMITTER_NAME",
  "GIT_CONFIG_COUNT",
  "GIT_CONFIG_GLOBAL",
  "GIT_CONFIG_NOSYSTEM",
  "GIT_CONFIG_SYSTEM",
];

function withoutGitIdentity(home, run) {
  const saved = new Map();
  const injected = Object.keys(process.env).filter(key => key.startsWith("GIT_CONFIG_KEY_") || key.startsWith("GIT_CONFIG_VALUE_"));
  for (const key of [...IDENTITY_KEYS, ...injected]) {
    saved.set(key, process.env[key]);
    delete process.env[key];
  }
  const savedHome = process.env.HOME;
  const savedXdg = process.env.XDG_CONFIG_HOME;
  process.env.HOME = home;
  process.env.XDG_CONFIG_HOME = home;
  process.env.GIT_CONFIG_NOSYSTEM = "1";
  process.env.GIT_CONFIG_GLOBAL = join(home, "no-gitconfig");
  try {
    return run();
  } finally {
    if (savedHome === undefined) delete process.env.HOME;
    else process.env.HOME = savedHome;
    if (savedXdg === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = savedXdg;
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

// verifies: none -- Checks the legacy-close test fixture helper commits without a git identity, not product behavior.
test("a historical close commits product paths when the machine has no git identity", () => {
  const workspace = fixtureDir("gdd-legacy-close-");
  const home = join(workspace, "empty-home");
  mkdirSync(home);
  withoutGitIdentity(home, () => {
    execFileSync("git", ["-C", workspace, "init", "--quiet", "-b", "main"]);
    writeFileSync(join(workspace, "product.txt"), "product\n");
    preTargetedCloseFixture(workspace, ["goal", "close", "--goal", "absent"]);
    const log = execFileSync("git", ["-C", workspace, "log", "-1", "--format=%an%n%ae%n%s"], { encoding: "utf8" });
    assert.equal(log, "Fixture\nfixture@example.invalid\ncommit product paths before close\n");
  });
  const localName = spawnSync("git", ["-C", workspace, "config", "--local", "user.name"], { encoding: "utf8" });
  assert.notEqual(localName.status, 0);
});
