// Process designer: Rodney Willis
// Real controller state, bounded independently of the source checkout's history.
import { fixtureDir } from "../../.gdd-controller/validators/fixture-temp.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { satisfiedWithEntries } from "../../.gdd-controller/test-support/acceptance-fixture.mjs";
import { fixtureControllerArgs } from "../../.gdd-controller/validators/session-fixture.mjs";

export function portfolioFixture() {
  const { root, goalId: eligibleGoal } = satisfiedWithEntries({ root: fixtureDir("gdd-app-portfolio-") });
  const { GDD_CERTIFICATION_CONFIG: ignored, ...env } = process.env;
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_TEST_WORKER_ID;
  const run = (...args) => {
    const result = spawnSync(process.execPath, fixtureControllerArgs([
      join(root, ".gdd-controller/gdd.mjs"), "--workspace", root, ...args,
    ]), { encoding: "utf8", env });
    assert.equal(result.status, 0, `${args.join(" ")}\n${result.stdout}\n${result.stderr}`);
    const answer = JSON.parse(result.stdout);
    assert.equal(answer.ok, true, JSON.stringify(answer));
    return answer;
  };
  const activeGoal = run("goal", "start", "--title", "Unfinished fixture goal",
    "--outcome", "Operators see fixture progress", "--success", "Fixture progress is visible",
    "--legacy-source", "test/portfolio-fixture", "--approved-by", "Fixture human").goal_id;
  run("work", "add", "--goal", activeGoal, "--title", "Build fixture progress", "--satisfies", "SC-0001");
  for (const [summary, flags] of [
    ["Pending blocking fixture risk", []],
    ["Pending nonblocking fixture risk", ["--non-blocking", "--affects", "SC-0001"]],
    ["Resolved blocking fixture risk", []],
  ]) run("finding", "add", "--goal", activeGoal, "--classification", "risk", "--summary", summary,
    "--why", "fixture finding whose blocking the test decides", ...flags);
  run("finding", "resolve", "--goal", activeGoal, "--node", "FIND-0003", "--resolution", "Disposable fixture risk was corrected");
  for (const question of ["Which completed fixture choice applies?", "Which pending fixture choice applies?"]) {
    run("decide", "request", "--goal", activeGoal, "--question", question,
      "--trigger", "material_intent_change", "--option", "Keep", "--option", "Change");
  }
  run("decide", "answer", "--goal", activeGoal, "--node", "DEC-0001", "--choice", "Keep",
    "--rationale", "Synthetic answer in disposable fixture only", "--approved-by", "Fixture human");
  const idea = run("idea", "capture", "--title", "Investigate fixture progress", "--need", "Understand fixture progress").idea_id;
  run("idea", "to-plan", "--idea", idea);
  return { root, eligibleGoal, activeGoal };
}
