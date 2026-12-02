// Process designer: Rodney Willis
import "./fixture-temp.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Reproduce the negative check by setting GDD_OWNER_POLICY to the policy extracted
// with git show 29b6b583a4ffc88df27c14d94d8693fa43138a74:.gdd-controller/controller/model-assignment-policy.md.
// Leave it unset to check the current policy. Only the policy input changes.
// verifies: B-21d3241c
test("model assignment policy names the source map and all 25 matching step owners", () => {
  const map = readFileSync(".gdd-controller/controller/one-job.md", "utf8");
  const policy = readFileSync(process.env.GDD_OWNER_POLICY || ".gdd-controller/controller/model-assignment-policy.md", "utf8");
  const steps = map.split(/\r?\n/).filter(row => /^\| \d+\./.test(row));
  const owners = policy.split(/\r?\n/).filter(row => /^\| \d+\./.test(row));
  assert.equal(steps.length, 25, "source map has all 25 steps");
  assert.equal(owners.length, 25, "policy has all 25 step owners");
  assert.ok(policy.includes("[One job per step](one-job.md)"), "policy links to its source map");
  for (const [index, step] of steps.entries()) {
    const cells = step.split("|").slice(1, -1).map(cell => cell.trim());
    assert.equal(owners[index], `| ${cells[0]} | ${cells[1]} |`, `owner for ${cells[0]}`);
  }
});
