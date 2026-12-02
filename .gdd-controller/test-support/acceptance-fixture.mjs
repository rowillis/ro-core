// Process designer: Rodney Willis
// Shared disposable acceptance producer, extracted from accept.test.mjs.
import {fixtureControllerArgs} from '../validators/session-fixture.mjs';
import {finishFixtureReview} from '../validators/certification-fixture.mjs';
import {fixtureDir} from '../validators/fixture-temp.mjs';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {cpSync,mkdirSync,writeFileSync,existsSync,realpathSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

/**
 * The per-checkout state a disposable workspace keeps out of git, written by the fixture itself: an
 * adopter's package ships no root .gitignore to copy, so copying the process source's failed there.
 */
// governs: B-227d1f94
export const FIXTURE_GITIGNORE = [
  ".gdd/context.json", ".gdd/ideas/", ".gdd/migration-ledger.json", ".gdd/storage.json", ".gdd/certification.json",
  ".gdd/.certify-receipts.json", ".gdd/.certify-last.json", ".gdd/reviews/", ".gdd/runs/",
  ".gdd/test-runs/*.log", ".gdd/test-runs/*.scratch/", ".gdd-app/.local/",
].join("\n") + "\n";

// governs: B-227d1f94
export function satisfiedWithEntries({ root = fixtureDir("gdd-app-accept-"), title = "Probe", slug = "probe" } = {}) {
  root = realpathSync(root);
  const git = (...args) => spawnSync("git", ["-C", root, ...args], { encoding: "utf8" });
  git("init", "-q", "-b", "main");
  git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "base");
  if (!existsSync(join(root, ".gdd-controller"))) {
    const controllerSource = fileURLToPath(new URL("../../.gdd-controller", import.meta.url));
    const validatorsDir = join(controllerSource, "validators");
    cpSync(controllerSource, join(root, ".gdd-controller"), {
      recursive: true,
      filter: (src) => src !== validatorsDir && !src.startsWith(`${validatorsDir}\\`) && !src.startsWith(`${validatorsDir}/`),
    });
  }
  if (!existsSync(join(root, ".gitignore"))) writeFileSync(join(root, ".gitignore"), FIXTURE_GITIGNORE);
  const { GDD_CERTIFICATION_CONFIG: ignored, ...env } = process.env;
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_TEST_WORKER_ID;
  const gdd = (...args) => {
    const result = spawnSync(process.execPath, fixtureControllerArgs([join(root, ".gdd-controller/gdd.mjs"), "--workspace", root, "--actor", "agent", "--now", "2026-09-25T12:00:00Z", ...args]),
      { encoding: "utf8", env: { ...env, GDD_GATES_RUNNING: "1" } });
    assert.equal(result.status, 0, `${args.join(" ")}\n${result.stdout}\n${result.stderr}`);
    const answer = JSON.parse(result.stdout);
    assert.equal(answer.ok, true, JSON.stringify(answer));
    return answer;
  };
  if (!existsSync(join(root, ".gdd"))) assert.equal(gdd("init").ok, true);
  gdd("test", "configure", "--pattern", `${slug}.test.mjs`, "--command", "node --test --test-reporter=./.gdd-controller/lib/node-test-reporter.mjs --test-name-pattern={names} {files}", "--results", "node", "--approved-by", "Fixture human");
  const defect = gdd("behavior", "capture", "--statement", `The ${slug} probe prints nothing.`, "--applies-to", `src/${slug}.mjs`, "--defect", "it should print the time").behavior_id;
  const goalId = gdd("goal", "start", "--title", title, "--outcome", "the probe prints the time", "--success", "the time is printed", "--slug", slug, "--from-defect", defect,
    "--input-form", "none|the probe fixture reads no input it does not control").goal_id;
  gdd("work", "add", "--goal", goalId, "--title", "print it", "--satisfies", "SC-0001");
  gdd("work", "start", "--goal", goalId, "--node", "WORK-0001");
  // `work add` only guesses; `work done` is where the claim binds, so restate it here.
  gdd("work", "done", "--goal", goalId, "--node", "WORK-0001", "--satisfies", "SC-0001",
    "--claim", "printing the time is what makes the time printed, so this item serves SC-0001 directly");
  gdd("evidence", "record", "--goal", goalId, "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "printed");
  // Close derives its changed set from the goal's commits, so this fixture's own
  // commit is judged: --goal records the amendment as this goal's behavior delta.
  gdd("behavior", "amend", "--behavior", defect, "--goal", goalId, "--resolves-defect", "--statement", "The probe prints the time.");
  /**
   * The declaration the corrected behavior is about. A behavior needs a
   * `governs:` anchor over a path it applies to and a `verifies:` anchor on
   * the test case that checks it, as a pair; the test file below carries the
   * other half. One root can hold several of these fixtures, so the file is
   * named for the slug: a shared name would let the next fixture overwrite the
   * previous one's only `governs:` anchor, and close would then refuse
   * `behavior_subject_lost` for a behavior whose code is still there.
   */
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(join(root, `src/${slug}.mjs`), `// governs: ${defect}
export function probeTime(now = new Date()) {
  return now.toISOString();
}
`);
  writeFileSync(join(root, `${slug}.test.mjs`), `import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
// verifies: ${defect}
test("the acceptance fixture records its corrected behavior", () => {
  const behavior = JSON.parse(readFileSync(new URL("./.gdd/behaviors/${defect}.json", import.meta.url), "utf8"));
  assert.equal(behavior.statement, "The probe prints the time.");
  assert.equal(behavior.defect, undefined);
});
`);
  writeFileSync(join(root, "reviewer.mjs"), `import { readFileSync } from "node:fs";
// governs: none
import { fixtureReport } from "./.gdd-controller/test-support/certification-fixture-output.mjs";
// governs: none
process.stdout.write(fixtureReport(readFileSync(process.argv[2], "utf8")));
// governs: none
process.stdout.write(${JSON.stringify("Minor findings (non-blocking)\n- the time has no zone\n\nNotes (non-blocking)\n- clearer message\n")});
`);
  assert.equal(gdd("certify", "configure", "--reviewer", "fixture", "--invoke", `node ${join(root, "reviewer.mjs").replace(/\\/g, "/")} {brief}`, "--approved-by", "Rodney Willis").ok, true);
  gdd("test", "registry", "init", "--goal", goalId, "--test", `${slug}.test.mjs::the acceptance fixture records its corrected behavior`);
  assert.equal(git("add", "-A").status, 0);
  assert.equal(git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", "acceptance fixture with targeted proof").status, 0);
  // certify run refuses while a required test is still pending, so the targeted proof runs first.
  const targeted = gdd("test", "run", "--goal", goalId);
  assert.equal(targeted.passed, true, JSON.stringify(targeted));
  assert.equal(targeted.dirty, false, JSON.stringify(targeted));
  const first = gdd("certify", "run", "--goal", goalId, "--json");
  assert.equal(first.phase, "review");
  const args = ["certify", "run", "--goal", goalId, "--json"];
  const run = first.verdict === "PASS" ? first : finishFixtureReview(gdd(...args), args => gdd(...args), args, root);
  assert.equal(run.ok, true, JSON.stringify(run));
  assert.equal(run.verdict, "PASS");
  gdd("evidence", "record", "--goal", goalId, "--subject", goalId, "--kind", "certification", "--verdict", "pass", "--basis", "verified",
    "--producer", "agent", "--certifier", "fixture", "--transcript-fingerprint", run.transcript_fingerprint, "--summary", "passed");
  const closed = gdd("goal", "close", "--goal", goalId);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.equal(git("add", "-A").status, 0);
  assert.equal(git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", "close acceptance fixture").status, 0);
  assert.equal(gdd("goal", "land", "--goal", goalId).ok, true);
  return { root, goalId, status: gdd("status", "--goal", goalId) };
}

