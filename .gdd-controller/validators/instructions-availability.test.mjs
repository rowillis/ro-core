// Process designer: Rodney Willis
// The agent instructions, policies and rendered client surfaces describe the
// outcome-preserving control routes as available, because every one of them is
// implemented. A leftover migration banner ("WORK-0001 changes these
// instructions; later nodes implement the new routes") or conditional wording
// ("once that command is available") reads to an agent as permission to skip
// decide propose / proposal assess / decide resolve and ask a person instead.
import "./fixture-temp.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const processRoot = fileURLToPath(new URL("..", import.meta.url));
const repoRoot = join(processRoot, "..");
const controller = join(processRoot, "gdd.mjs");

const UNAVAILABLE = [
  /WORK-0001 (changes these instructions|aligns contracts)/,
  /later (goal )?nodes implement/i,
  /not claims of availability/i,
  /until (those routes are available|implemented\b)/i,
  /once that command is available/i,
  /routes are being implemented/i,
  /\btarget contract\b/i,
  /until WORK-\d{4}/,
  /\bnot yet available\b/i,
];

function markdown(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return markdown(path);
    return entry.name.endsWith(".md") ? [path] : [];
  });
}

function surfaces() {
  const sources = ["interfaces", "controller", "agents"].flatMap((dir) => markdown(join(processRoot, dir)));
  const rendered = ["CLAUDE.md", "AGENTS.md", ".github/copilot-instructions.md"].map((file) => join(repoRoot, file)).filter(existsSync);
  return [...sources, ...rendered];
}

// verifies: B-0a7a1106
test("instructions, policies and rendered surfaces never describe the implemented control routes as unavailable", () => {
  const offenders = [];
  for (const path of surfaces()) {
    readFileSync(path, "utf8").split("\n").forEach((line, index) => {
      for (const pattern of UNAVAILABLE) {
        if (pattern.test(line)) offenders.push(`${relative(repoRoot, path)}:${index + 1} matches ${pattern}`);
      }
    });
  }
  assert.deepEqual(offenders, []);
});

// verifies: B-0a7a1106
test("every control route the agent instructions name exists in the live command registry", () => {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(process.execPath, [controller, "help", "--json"], { encoding: "utf8", env });
  assert.equal(result.status, 0, result.stderr);
  const commands = new Set(JSON.parse(result.stdout).commands);
  const instructions = readFileSync(join(processRoot, "interfaces", "instructions.md"), "utf8");
  for (const route of ["decide propose", "proposal assess", "decide resolve", "handoff"]) {
    assert.ok(commands.has(route), `${route} is not a live command`);
    assert.ok(instructions.includes(`gdd ${route}`), `instructions.md does not name gdd ${route}`);
  }
});
