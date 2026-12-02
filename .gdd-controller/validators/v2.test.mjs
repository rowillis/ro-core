// Process designer: Rodney Willis
import { fixtureDir } from "./fixture-temp.mjs";
import { preTargetedCloseFixture } from "./legacy-close-fixture.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

/** The explicit none a fixture goal states when a test gives no --input-form of its own. */
const FIXTURE_NONE = ["--input-form", "none|these fixtures create goals only to exercise the lifecycle"];

// An orchestrator's GDD_CERTIFICATION_CONFIG pins one real certification; every
// fixture here configures its own reviewer, so it must not inherit that one.
delete process.env.GDD_CERTIFICATION_CONFIG;

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));

const ROOT_FLAGS = ["--from-plan", "--from-defect", "--legacy-source"];

/**
 * These goals exist to test plan/behavior binding and idea slicing, not the
 * root check or certification. A bare "goal start"/"idea to-goal" gets the
 * cheapest valid root (--from-defect, freshly minted per call so two goals
 * in one workspace never collide over the same defect). A "goal close"
 * call gets that defect resolved and a manual certification pass recorded
 * first, whether or not the close itself is expected to succeed — otherwise
 * a test expecting a different refusal (e.g. retire_not_completed,
 * behavior_overlap_unaddressed) would see completion_not_satisfied instead,
 * since the completion audit runs before the retires/overlap checks. A
 * plan-funneled "plan emit"/"plan to-goal" already carries its own root and
 * is left untouched.
 */
const fixtureDefectCounters = new Map();
function fixtureDefectBehavior(workspace) {
  const count = (fixtureDefectCounters.get(workspace) || 0) + 1;
  fixtureDefectCounters.set(workspace, count);
  const captured = gdd(workspace, ["behavior", "capture",
    "--statement", `Fixture behaviour ${count} for tests that need a --from-defect root.`,
    "--applies-to", "test/fixture.ts",
    "--defect", "fixture defect; not meant to be resolved"]);
  assert.equal(captured.ok, true, JSON.stringify(captured));
  return captured.behavior_id;
}

function satisfyCertificationCloseChecks(workspace, goalId, now) {
  const goal = JSON.parse(readFileSync(join(workspace, `.gdd/goals/${goalId}/goal.json`), "utf8"));
  const defectId = goal.origin?.defect_behavior_id;
  if (defectId) {
    const behavior = JSON.parse(readFileSync(join(workspace, `.gdd/behaviors/${defectId}.json`), "utf8"));
    if (behavior.defect) gdd(workspace, ["behavior", "amend", "--behavior", defectId, "--resolves-defect"], { now });
  }
  if (goal.certification_required) {
    gdd(workspace, ["evidence", "record", "--goal", goalId, "--subject", goalId, "--kind", "certification", "--verdict", "pass",
      "--producer", "opus/reasoning", "--certifier", "a person", "--manual", "--approved-by", "Rodney Willis", "--basis", "verified",
      "--summary", "certified for fixture purposes"], { now });
  }
}

function gdd(workspace, args, { now = "2026-08-19T12:00:00Z" } = {}) {
  preTargetedCloseFixture(workspace, args);
  let finalArgs = args;
  if ((args[0] === "goal" && args[1] === "start") || (args[0] === "idea" && args[1] === "to-goal")) {
    if (!args.some((flag) => ROOT_FLAGS.includes(flag))) {
      finalArgs = [...args, ...FIXTURE_NONE, "--from-defect", fixtureDefectBehavior(workspace)];
    }
  } else if (args[0] === "goal" && args[1] === "close") {
    satisfyCertificationCloseChecks(workspace, args[args.indexOf("--goal") + 1], now);
  }
  const argv = ["--workspace", workspace, "--actor", "tester", "--now", now, ...finalArgs];
  const result = spawnSync(process.execPath, [controller, ...argv], { encoding: "utf8" });
  assert.ok(result.stdout, `no output from: ${finalArgs.join(" ")}\n${result.stderr}`);
  return { ...JSON.parse(result.stdout), status: result.status };
}

function workspace() {
  const root = fixtureDir("gdd-v2-");
  gdd(root, ["init"]);
  return root;
}

function draft(path, heading, body) {
  const text = readFileSync(path, "utf8");
  const next = text.replace(
    new RegExp(`## ${heading}\\n\\n_Not drafted yet[\\s\\S]*?(?=\\n## |$)`),
    `## ${heading}\n\n${body}\n`,
  );
  writeFileSync(path, next);
}

function captureIdea(root) {
  return gdd(root, [
    "idea", "capture", "--title", "replace confluence",
    "--need", "The wiki is unsearchable and nobody can find the runbook",
  ]);
}

// verifies: B-d673d935
test("an idea stays open after emitting several goals", () => {
  const root = workspace();
  captureIdea(root);
  const first = gdd(root, [
    "idea", "to-goal", "--idea", "replace-confluence",
    "--title", "SSO login",
    "--outcome", "Staff sign in with SAML",
    "--success", "an unauthenticated request is redirected to the IdP",
  ]);
  const second = gdd(root, [
    "idea", "to-goal", "--idea", "replace-confluence",
    "--title", "Page authoring",
    "--outcome", "Staff can create a page",
    "--success", "a signed-in user publishes a page that others can read",
  ]);
  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  const idea = JSON.parse(readFileSync(join(root, ".gdd/ideas/IDEA-2026-08-replace-confluence/idea.json"), "utf8"));
  assert.equal(idea.status, "open");
  assert.deepEqual(idea.goal_ids, [first.goal.goal_id, second.goal.goal_id]);
  const listed = gdd(root, ["goals", "--idea", "replace-confluence"]);
  assert.equal(listed.goals.length, 2);
  assert.equal(listed.not_in_this_checkout, undefined);
});

// verifies: B-f03835e5
test("a stream plan emits several goals and then closes", () => {
  const root = workspace();
  captureIdea(root);
  const created = gdd(root, ["idea", "to-plan", "--idea", "replace-confluence", "--name", "page authoring"]);
  const path = join(root, created.plan);
  draft(path, "Workflows", "An author creates, edits, and versions a page.");
  draft(path, "Specifications", "Keep existing login. Establish page revisions.\n\nKeep: none yet.\nReplace: none.\nEstablish: a page has one current revision.");
  gdd(root, ["plan", "specify", "--plan", created.plan]);

  const one = gdd(root, [
    "plan", "emit", ...FIXTURE_NONE, "--plan", created.plan,
    "--title", "Create and edit a page",
    "--outcome", "An author publishes a page",
    "--success", "a signed-in user can create and edit a page",
  ]);
  assert.equal(one.ok, true, JSON.stringify(one));
  const two = gdd(root, [
    "plan", "emit", ...FIXTURE_NONE, "--plan", created.plan,
    "--title", "Version history",
    "--outcome", "Prior revisions remain readable",
    "--success", "an author can open a prior revision without changing the current one",
  ]);
  assert.equal(two.ok, true, JSON.stringify(two));

  const document = readFileSync(path, "utf8");
  assert.equal(document.includes("> Status: Specifying"), true);
  assert.equal(document.includes("> Status: Converted"), false);
  assert.ok(document.includes(one.goal_id));
  assert.ok(document.includes(two.goal_id));

  assert.equal(gdd(root, ["plan", "to-goal", ...FIXTURE_NONE, "--plan", created.plan, "--outcome", "x", "--success", "y"]).code, "plan_emitting");

  const closed = gdd(root, ["plan", "close", "--plan", created.plan]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.equal(readFileSync(path, "utf8").includes("> Status: Closed"), true);
  assert.equal(gdd(root, ["plan", "emit", ...FIXTURE_NONE, "--plan", created.plan, "--outcome", "x", "--success", "y"]).code, "plan_closed");
});

// verifies: B-8aa821e5
test("parking an idea marks the linked plan without changing its status", () => {
  const root = workspace();
  captureIdea(root);
  const created = gdd(root, ["idea", "to-plan", "--idea", "replace-confluence", "--name", "search"]);
  const path = join(root, created.plan);
  const parked = gdd(root, ["idea", "park", "--idea", "replace-confluence", "--reason", "not this quarter"]);
  assert.equal(parked.ok, true);
  const text = readFileSync(path, "utf8");
  assert.equal(text.includes("> Status: Planning"), true);
  assert.equal(text.includes("> Disposition: Parked"), true);
  assert.equal(gdd(root, ["plan", "specify", "--plan", created.plan]).code, "idea_not_open");

  gdd(root, ["idea", "reopen", "--idea", "replace-confluence"]);
  assert.equal(readFileSync(path, "utf8").includes("> Disposition:"), false);
});

// verifies: B-5f38df88
test("a stray unparseable file in .gdd/plans/ draws no unreadable-plan note from an unrelated idea's park", () => {
  const root = workspace();
  captureIdea(root);
  const created = gdd(root, ["idea", "to-plan", "--idea", "replace-confluence", "--name", "search"]);
  const path = join(root, created.plan);
  writeFileSync(join(root, ".gdd/plans/stray.md"), "Not a plan document, just a stray note.\n");
  const parked = gdd(root, ["idea", "park", "--idea", "replace-confluence", "--reason", "not this quarter"]);
  assert.equal(parked.ok, true);
  assert.equal((parked.changes || []).some((line) => line.includes("stray.md")), false);
  assert.equal((parked.changes || []).some((line) => line.includes(created.plan) && line.includes("disposition -> Parked")), true);
  assert.equal(readFileSync(path, "utf8").includes("> Disposition: Parked"), true);
});

// verifies: B-5f38df88
test("an idea's own linked plan still draws the unreadable-plan note, with no Disposition written, when it cannot be parsed", () => {
  const root = workspace();
  captureIdea(root);
  const created = gdd(root, ["idea", "to-plan", "--idea", "replace-confluence", "--name", "search"]);
  const path = join(root, created.plan);
  const corrupted = "Corrupted: no Plan header here.\n";
  writeFileSync(path, corrupted);
  const parked = gdd(root, ["idea", "park", "--idea", "replace-confluence", "--reason", "not this quarter"]);
  assert.equal(parked.ok, true);
  assert.equal(
    (parked.changes || []).some((line) => line.includes(created.plan) && line.includes("unreadable") && line.includes("disposition not written")),
    true,
  );
  assert.equal(readFileSync(path, "utf8"), corrupted);
});

// verifies: B-5f38df88
test("discard applies the same stray-silence and own-plan-reported rules as park", () => {
  const root = workspace();
  captureIdea(root);
  const clean = gdd(root, ["idea", "to-plan", "--idea", "replace-confluence", "--name", "search"]);
  const broken = gdd(root, ["idea", "to-plan", "--idea", "replace-confluence", "--name", "notes"]);
  writeFileSync(join(root, broken.plan), "Corrupted: no Plan header here.\n");
  writeFileSync(join(root, ".gdd/plans/stray.md"), "Not a plan document, just a stray note.\n");
  const discarded = gdd(root, ["idea", "discard", "--idea", "replace-confluence", "--reason", "not viable"]);
  assert.equal(discarded.ok, true);
  assert.equal((discarded.changes || []).some((line) => line.includes("stray.md")), false);
  assert.equal(
    (discarded.changes || []).some((line) => line.includes(broken.plan) && line.includes("unreadable") && line.includes("disposition not written")),
    true,
  );
  assert.equal(readFileSync(join(root, clean.plan), "utf8").includes("> Disposition: Dropped"), true);
});

// verifies: B-5f38df88
test("reopen applies the same stray-silence and own-plan-reported rules as park", () => {
  const root = workspace();
  captureIdea(root);
  const clean = gdd(root, ["idea", "to-plan", "--idea", "replace-confluence", "--name", "search"]);
  const broken = gdd(root, ["idea", "to-plan", "--idea", "replace-confluence", "--name", "notes"]);
  gdd(root, ["idea", "park", "--idea", "replace-confluence", "--reason", "not this quarter"]);
  writeFileSync(join(root, broken.plan), "Corrupted: no Plan header here.\n");
  writeFileSync(join(root, ".gdd/plans/stray.md"), "Not a plan document, just a stray note.\n");
  const reopened = gdd(root, ["idea", "reopen", "--idea", "replace-confluence"]);
  assert.equal(reopened.ok, true);
  assert.equal((reopened.changes || []).some((line) => line.includes("stray.md")), false);
  assert.equal(
    (reopened.changes || []).some((line) => line.includes(broken.plan) && line.includes("unreadable") && line.includes("disposition not written")),
    true,
  );
  assert.equal(readFileSync(join(root, clean.plan), "utf8").includes("> Disposition:"), false);
});

// verifies: B-5f38df88
test("a directory sitting under .gdd/plans/ with a .md name is treated as unreadable, not a crash, and does not stop the idea's own plan from being dispositioned", () => {
  const root = workspace();
  captureIdea(root);
  const created = gdd(root, ["idea", "to-plan", "--idea", "replace-confluence", "--name", "search"]);
  const path = join(root, created.plan);
  mkdirSync(join(root, ".gdd/plans/0000-stray-dir.md"));
  const parked = gdd(root, ["idea", "park", "--idea", "replace-confluence", "--reason", "not this quarter"]);
  assert.equal(parked.ok, true);
  assert.equal((parked.changes || []).some((line) => line.includes("0000-stray-dir.md")), false);
  assert.equal(readFileSync(path, "utf8").includes("> Disposition: Parked"), true);
});

// verifies: B-8ec9dfd4
test("plan drop marks an unlinked plan Dropped", () => {
  const root = workspace();
  const created = gdd(root, ["plan", "new", "--name", "orphan stream", "--concept", "A stream with no idea behind it."]);
  const dropped = gdd(root, ["plan", "drop", "--plan", created.plan, "--reason", "cancelled"]);
  assert.equal(dropped.ok, true);
  assert.equal(dropped.disposition, "Dropped");
  assert.equal(gdd(root, ["plan", "specify", "--plan", created.plan]).code, "plan_not_alive");
});

// verifies: B-32f943f0
test("goal close refuses unaddressed behavior overlap and accepts retire", () => {
  const root = workspace();
  const captured = gdd(root, [
    "behavior", "capture",
    "--statement", "Unauthenticated requests redirect to the identity provider.",
    "--applies-to", "src/auth/login.ts",
    ]);
  const started = gdd(root, [
    "goal", "start",
    "--title", "Change the login redirect",
    "--outcome", "Login no longer uses the old redirect",
    "--success", "the new handler is the only redirect",
    "--retires", captured.behavior_id,
  ], { now: "2026-08-04T09:00:00Z" });
  assert.equal(started.ok, true, JSON.stringify(started));

  // Satisfy the lightweight completion path: add evidence for the criterion.
  const goalId = started.goal_id;
  gdd(root, ["evidence", "record", "--goal", goalId, "--subject", "SC-0001", "--kind", "test",
    "--verdict", "pass", "--summary", "redirect test passed", "--reference", "test/login"]);

  const blocked = gdd(root, [
    "goal", "close", "--goal", goalId,
    "--changed", "src/auth/login.ts",
  ]);
  assert.equal(blocked.ok, false, JSON.stringify(blocked));
  assert.equal(blocked.code, "retire_not_completed");

  gdd(root, ["behavior", "remove", "--behavior", captured.behavior_id,
    "--reason", "login now uses the new handler", "--approved-by", "tester"]);
  const closed = gdd(root, [
    "goal", "close", "--goal", goalId,
    "--changed", "src/auth/login.ts",
  ]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
});

// verifies: B-79881a88
test("evidence misfiled against an accepted goal can be withdrawn", () => {
  const root = workspace();
  const started = gdd(root, [
    "goal", "start",
    "--title", "Ship the parser",
    "--outcome", "Cookies are read by one parser",
    "--success", "every cookie reader uses the parser",
  ], { now: "2026-08-05T09:00:00Z" });
  gdd(root, ["evidence", "record", "--goal", started.goal_id, "--subject", "SC-0001", "--kind", "test",
    "--verdict", "pass", "--summary", "parser tests passed", "--reference", "test/session"]);
  gdd(root, ["goal", "close", "--goal", started.goal_id]);
  gdd(root, ["goal", "accept", "--goal", started.goal_id, "--approved-by", "tester"]);

  // An accepted goal accepts evidence record, so it must accept the correction
  // too. Allowing only the write leaves a misfiling permanent.
  const misfiled = gdd(root, ["evidence", "record", "--goal", started.goal_id, "--subject", "SC-0001",
    "--kind", "test", "--verdict", "pass", "--summary", "belongs to another goal", "--reference", "test/elsewhere"]);
  assert.equal(misfiled.ok, true, JSON.stringify(misfiled));
  const node = misfiled.changes.join(" ").match(/EVD-\d+/g).pop();

  const withdrawn = gdd(root, ["evidence", "inadmissible", "--goal", started.goal_id,
    "--node", node, "--reason", "filed against the wrong goal"]);
  assert.equal(withdrawn.ok, true, JSON.stringify(withdrawn));
});

// verifies: B-32f943f0
test("a goal closes over the behaviors it established without waiving them", () => {
  const root = workspace();
  const started = gdd(root, [
    "goal", "start",
    "--title", "Add a cookie parser",
    "--outcome", "Session cookies are read by one parser",
    "--success", "every cookie reader uses the parser",
  ], { now: "2026-08-05T09:00:00Z" });
  gdd(root, ["evidence", "record", "--goal", started.goal_id, "--subject", "SC-0001", "--kind", "test",
    "--verdict", "pass", "--summary", "parser tests passed", "--reference", "test/session"]);
  // `gdd next` routes capture_behavior before close_goal, so a goal's own
  // captures always land on the paths it changed. Waiving them as unaffected
  // would assert the change did not affect what the change created.
  const captured = gdd(root, [
    "behavior", "capture",
    "--statement", "Session cookies are read by a single parser.",
    "--applies-to", "src/auth/session.ts",
    "--goal", started.goal_id,
  ]);
  const closed = gdd(root, [
    "goal", "close", "--goal", started.goal_id,
    "--changed", "src/auth/session.ts",
  ]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.ok(captured.behavior_id);
});

// verifies: B-32f943f0, B-5c7e12da
test("goal close refuses a touched behavior that was neither preserved nor waived", () => {
  const root = workspace();
  const captured = gdd(root, [
    "behavior", "capture",
    "--statement", "Session cookies are httpOnly and Secure.",
    "--applies-to", "src/auth/session.ts",
    ]);
  const started = gdd(root, [
    "goal", "start",
    "--title", "Tweak session helpers",
    "--outcome", "Session helpers share one parser",
    "--success", "the parser is used by every cookie reader",
  ], { now: "2026-08-05T09:00:00Z" });
  gdd(root, ["evidence", "record", "--goal", started.goal_id, "--subject", "SC-0001", "--kind", "test",
    "--verdict", "pass", "--summary", "parser tests passed", "--reference", "test/session"]);

  const blocked = gdd(root, [
    "goal", "close", "--goal", started.goal_id,
    "--changed", "src/auth/session.ts",
  ]);
  assert.equal(blocked.code, "behavior_overlap_unaddressed");
  assert.equal(blocked.details.unaddressed[0].behavior_id, captured.behavior_id);

  // Waiving the overlap is not a delta on its own: the goal changed code and
  // has still said nothing about what changed.
  const waivedOnly = gdd(root, [
    "goal", "close", "--goal", started.goal_id,
    "--changed", "src/auth/session.ts",
    "--unaffected", `${captured.behavior_id}|the session helpers moved; the httpOnly and Secure flags were not read or written`,
  ]);
  assert.equal(waivedOnly.code, "no_behavior_delta", JSON.stringify(waivedOnly));

  gdd(root, ["behavior", "capture", "--goal", started.goal_id,
    "--statement", "Every cookie reader in the session helpers goes through one parser.",
    "--applies-to", "src/auth/session.ts"]);
  const waived = gdd(root, [
    "goal", "close", "--goal", started.goal_id,
    "--changed", "src/auth/session.ts",
    "--unaffected", `${captured.behavior_id}|the session helpers moved; the httpOnly and Secure flags were not read or written`,
  ]);
  assert.equal(waived.ok, true, JSON.stringify(waived));
});

// verifies: B-743e7ac6, B-5c7e12da
test("a behavior preserved through goal amend satisfies enforceBehaviorOverlap exactly as one preserved at goal start", () => {
  const root = workspace();
  const started = gdd(root, [
    "goal", "start",
    "--title", "Add a cookie parser",
    "--outcome", "Session cookies are read by one parser",
    "--success", "every cookie reader uses the parser",
  ], { now: "2026-08-05T09:00:00Z" });
  gdd(root, ["evidence", "record", "--goal", started.goal_id, "--subject", "SC-0001", "--kind", "test",
    "--verdict", "pass", "--summary", "parser tests passed", "--reference", "test/session"]);
  const captured = gdd(root, [
    "behavior", "capture",
    "--statement", "Session cookies are httpOnly and Secure.",
    "--applies-to", "src/auth/session.ts",
    ]);

  // Discovered mid-flight, after the goal already exists — exactly the case
  // `goal start --preserves` cannot reach (B-743e7ac6).
  const amended = gdd(root, ["goal", "amend", "--goal", started.goal_id,
    "--preserves", captured.behavior_id, "--approved-by", "rodney"]);
  assert.equal(amended.ok, true, JSON.stringify(amended));
  const constraintId = amended.event.payload.added[0];

  // Preservation evidence is credited only against the anchored code HEAD
  // holds, so the governed declaration is committed before it is recorded.
  spawnSync("git", ["-C", root, "init", "--quiet"]);
  mkdirSync(join(root, "src/auth"), { recursive: true });
  writeFileSync(join(root, "src/auth/session.ts"),
    `// governs: ${captured.behavior_id}\nexport function sessionCookieFlags() {\n  return { httpOnly: true, secure: true };\n}\n`);
  spawnSync("git", ["-C", root, "add", "-A"]);
  spawnSync("git", ["-C", root, "-c", "user.name=A", "-c", "user.email=a@b.com", "commit", "--quiet", "-m", "anchor the preserved behavior"]);

  // The freshly bound constraint has no evidence yet, so the completion audit
  // itself refuses before `enforceBehaviorOverlap` is ever reached — the same
  // shape as any other newly added constraint, whether bound at `goal start`
  // or, as here, by `goal amend --preserves`.
  const blocked = gdd(root, [
    "goal", "close", "--goal", started.goal_id,
    "--changed", "src/auth/session.ts",
  ]);
  assert.equal(blocked.code, "completion_not_satisfied");
  assert.ok(
    blocked.details.failing.some((check) => check.id === "constraint_evidence"
      && check.errors.includes(`${constraintId} lacks current passing evidence`)),
    JSON.stringify(blocked.details),
  );

  gdd(root, ["evidence", "record", "--goal", started.goal_id, "--subject", constraintId, "--kind", "test",
    "--verdict", "pass", "--summary", "session cookie flags verified", "--reference", "test/session-cookies"]);

  // Preserving is a statement that a rule still holds, not a statement about
  // what this goal changed, so the delta check still has to be answered.
  const undeclared = gdd(root, [
    "goal", "close", "--goal", started.goal_id,
    "--changed", "src/auth/session.ts",
  ]);
  assert.equal(undeclared.code, "no_behavior_delta", JSON.stringify(undeclared));

  const delta = gdd(root, ["behavior", "capture", "--goal", started.goal_id,
    "--statement", "One cookie parser reads session cookies for every caller.",
    "--applies-to", "src/auth/session.ts"]);
  // Anchored on its own declaration, so the preserved one HEAD holds is unchanged.
  writeFileSync(join(root, "src/auth/session.ts"), `${readFileSync(join(root, "src/auth/session.ts"), "utf8")}
// governs: ${delta.behavior_id}
export function parseSessionCookie(header) {
  return header;
}
`);
  mkdirSync(join(root, "test"), { recursive: true });
  writeFileSync(join(root, "test/session.test.mjs"),
    `import test from "node:test";\n\n// verifies: ${delta.behavior_id}\ntest("one parser reads session cookies", () => {});\n`);
  spawnSync("git", ["-C", root, "add", "-A"]);
  spawnSync("git", ["-C", root, "-c", "user.name=A", "-c", "user.email=a@b.com", "commit", "--quiet", "-m", "anchor the delta"]);
  const closed = gdd(root, [
    "goal", "close", "--goal", started.goal_id,
    "--changed", "src/auth/session.ts",
  ]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
});

// verifies: B-f698eb95
test("plan specify binds preserve and retire callouts", () => {
  const root = workspace();
  const keep = gdd(root, [
    "behavior", "capture",
    "--statement", "Login is SAML only.",
    "--applies-to", "src/auth/**",
    ]);
  const replace = gdd(root, [
    "behavior", "capture",
    "--statement", "Pages are stored as a single blob with no revisions.",
    "--applies-to", "src/pages/**",
    ]);
  const created = gdd(root, ["plan", "new", "--name", "versions", "--concept", "Pages gain immutable history."]);
  const path = join(root, created.plan);
  draft(path, "Workflows", "An author opens a prior revision.");
  const specified = gdd(root, [
    "plan", "specify", "--plan", created.plan,
    "--preserves", keep.behavior_id,
    "--retires", replace.behavior_id,
  ]);
  assert.equal(specified.ok, true, JSON.stringify(specified));
  const text = readFileSync(path, "utf8");
  assert.ok(text.includes(`> Preserves: ${keep.behavior_id}`));
  assert.ok(text.includes(`> Retires: ${replace.behavior_id}`));
});

// verifies: B-8430366d
test("goal start --from-plan, used directly rather than through plan emit/plan to-goal, inherits the plan's live Preserves and Retires", () => {
  const root = workspace();
  const keep = gdd(root, [
    "behavior", "capture", "--statement", "Login is SAML only.",
    "--applies-to", "src/auth/**", ]);
  const replace = gdd(root, [
    "behavior", "capture", "--statement", "Pages are stored as a single blob with no revisions.",
    "--applies-to", "src/pages/**", ]);
  const created = gdd(root, ["plan", "new", "--name", "direct-callouts", "--concept", "Pages gain immutable history."]);
  const path = join(root, created.plan);
  draft(path, "Workflows", "An author opens a prior revision.");
  draft(path, "Specifications", "A revision is immutable once written.");
  gdd(root, ["plan", "specify", "--plan", created.plan,
    "--preserves", keep.behavior_id, "--retires", replace.behavior_id]);

  // Before this fix, `goal start --from-plan` read only --preserves/--retires
  // flags, never the plan's own callout, so a goal minted directly from a
  // fully drafted plan silently dropped both promises (B-8430366d).
  const started = gdd(root, [
    "goal", "start", ...FIXTURE_NONE, "--from-plan", created.plan,
    "--title", "History directly", "--outcome", "Prior revisions remain readable",
    "--success", "an author opens a prior revision without changing the current one",
  ]);
  assert.equal(started.ok, true, JSON.stringify(started));
  assert.deepEqual(started.goal.constraints.map((c) => c.behavior_id), [keep.behavior_id]);
  assert.deepEqual(started.goal.retires, [replace.behavior_id]);
  const onDisk = JSON.parse(readFileSync(join(root, ".gdd/goals", started.goal_id, "goal.json"), "utf8"));
  assert.deepEqual(onDisk.constraints.map((c) => c.behavior_id), [keep.behavior_id]);
  assert.deepEqual(onDisk.retires, [replace.behavior_id]);
});

// verifies: B-8430366d
test("goal start --from-plan, used directly, drops a stale Preserves/Retires entry rather than staying silent about it", () => {
  const root = workspace();
  const keep = gdd(root, [
    "behavior", "capture", "--statement", "Login is SAML only.",
    "--applies-to", "src/auth/**", ]);
  const doomedPreserve = gdd(root, [
    "behavior", "capture", "--statement", "The editor autosaves every thirty seconds.",
    "--applies-to", "src/editor/**", ]);
  const doomedRetire = gdd(root, [
    "behavior", "capture", "--statement", "Pages are stored as a single blob with no revisions.",
    "--applies-to", "src/pages/**", ]);
  const created = gdd(root, ["plan", "new", "--name", "direct-stale-callouts", "--concept", "Pages gain immutable history."]);
  const path = join(root, created.plan);
  draft(path, "Workflows", "An author opens a prior revision.");
  draft(path, "Specifications", "A revision is immutable once written.");
  gdd(root, ["plan", "specify", "--plan", created.plan,
    "--preserves", keep.behavior_id, "--preserves", doomedPreserve.behavior_id,
    "--retires", doomedRetire.behavior_id]);
  gdd(root, ["behavior", "remove", "--behavior", doomedPreserve.behavior_id,
    "--reason", "the editor no longer autosaves", "--approved-by", "tester"]);
  gdd(root, ["behavior", "remove", "--behavior", doomedRetire.behavior_id,
    "--reason", "pages already gained history", "--approved-by", "tester"]);

  const started = gdd(root, [
    "goal", "start", ...FIXTURE_NONE, "--from-plan", created.plan,
    "--title", "History directly", "--outcome", "Prior revisions remain readable",
    "--success", "an author opens a prior revision without changing the current one",
  ]);
  assert.equal(started.ok, true, JSON.stringify(started));
  assert.deepEqual(started.goal.constraints.map((c) => c.behavior_id), [keep.behavior_id]);
  assert.deepEqual(started.goal.retires, undefined);
  assert.deepEqual(
    [...started.dropped_callouts].sort((a, b) => a.behavior_id.localeCompare(b.behavior_id)),
    [
      { behavior_id: doomedPreserve.behavior_id, callout: "preserves" },
      { behavior_id: doomedRetire.behavior_id, callout: "retires" },
    ].sort((a, b) => a.behavior_id.localeCompare(b.behavior_id)),
  );
  assert.ok(started.changes.includes(`!preserves ${doomedPreserve.behavior_id} is retired and was not inherited`), JSON.stringify(started.changes));
  assert.ok(started.changes.includes(`!retires ${doomedRetire.behavior_id} is retired and was not inherited`), JSON.stringify(started.changes));
});

// verifies: B-03d66881
test("a --preserves/--retires flag given directly to goal start --from-plan replaces rather than adds to what the plan declares", () => {
  const root = workspace();
  const onPlan = gdd(root, [
    "behavior", "capture", "--statement", "Login is SAML only.",
    "--applies-to", "src/auth/**", ]);
  const named = gdd(root, [
    "behavior", "capture", "--statement", "Sessions expire after eight hours.",
    "--applies-to", "src/auth/**", ]);
  const created = gdd(root, ["plan", "new", "--name", "direct-override", "--concept", "Pages gain immutable history."]);
  const path = join(root, created.plan);
  draft(path, "Workflows", "An author opens a prior revision.");
  draft(path, "Specifications", "A revision is immutable once written.");
  gdd(root, ["plan", "specify", "--plan", created.plan, "--preserves", onPlan.behavior_id]);

  const started = gdd(root, [
    "goal", "start", ...FIXTURE_NONE, "--from-plan", created.plan, "--preserves", named.behavior_id,
    "--title", "History directly", "--outcome", "Prior revisions remain readable",
    "--success", "an author opens a prior revision without changing the current one",
  ]);
  assert.equal(started.ok, true, JSON.stringify(started));
  // Replace, not add: the plan's own onPlan behaviour is not also preserved.
  assert.deepEqual(started.goal.constraints.map((c) => c.behavior_id), [named.behavior_id]);
  assert.equal(started.dropped_callouts, undefined);
});

// verifies: B-03d66881
test("a --retires flag given directly to goal start --from-plan replaces rather than adds to what the plan declares", () => {
  const root = workspace();
  const onPlan = gdd(root, [
    "behavior", "capture", "--statement", "Pages are stored as a single blob with no revisions.",
    "--applies-to", "src/pages/**", ]);
  const named = gdd(root, [
    "behavior", "capture", "--statement", "Comments are stored inline with the page body.",
    "--applies-to", "src/pages/**", ]);
  const created = gdd(root, ["plan", "new", "--name", "direct-override-retires", "--concept", "Pages gain immutable history."]);
  const path = join(root, created.plan);
  draft(path, "Workflows", "An author opens a prior revision.");
  draft(path, "Specifications", "A revision is immutable once written.");
  gdd(root, ["plan", "specify", "--plan", created.plan, "--retires", onPlan.behavior_id]);

  const started = gdd(root, [
    "goal", "start", ...FIXTURE_NONE, "--from-plan", created.plan, "--retires", named.behavior_id,
    "--title", "History directly", "--outcome", "Prior revisions remain readable",
    "--success", "an author opens a prior revision without changing the current one",
  ]);
  assert.equal(started.ok, true, JSON.stringify(started));
  // Replace, not add: the plan's own onPlan behaviour is not also retired.
  assert.deepEqual(started.goal.retires, [named.behavior_id]);
  assert.equal(started.dropped_callouts, undefined);
});

// verifies: B-03d66881
test("a --preserves flag given directly to goal start --from-plan replaces only Preserves; Retires still inherits from the plan", () => {
  const root = workspace();
  const onPlanPreserve = gdd(root, [
    "behavior", "capture", "--statement", "Login is SAML only.",
    "--applies-to", "src/auth/**", ]);
  const namedPreserve = gdd(root, [
    "behavior", "capture", "--statement", "Sessions expire after eight hours.",
    "--applies-to", "src/auth/**", ]);
  const onPlanRetire = gdd(root, [
    "behavior", "capture", "--statement", "Pages are stored as a single blob with no revisions.",
    "--applies-to", "src/pages/**", ]);
  const created = gdd(root, ["plan", "new", "--name", "direct-mixed-override", "--concept", "Pages gain immutable history."]);
  const path = join(root, created.plan);
  draft(path, "Workflows", "An author opens a prior revision.");
  draft(path, "Specifications", "A revision is immutable once written.");
  gdd(root, ["plan", "specify", "--plan", created.plan,
    "--preserves", onPlanPreserve.behavior_id, "--retires", onPlanRetire.behavior_id]);

  const started = gdd(root, [
    "goal", "start", ...FIXTURE_NONE, "--from-plan", created.plan, "--preserves", namedPreserve.behavior_id,
    "--title", "History directly", "--outcome", "Prior revisions remain readable",
    "--success", "an author opens a prior revision without changing the current one",
  ]);
  assert.equal(started.ok, true, JSON.stringify(started));
  // The supplied --preserves replaces the plan's own Preserves entirely...
  assert.deepEqual(started.goal.constraints.map((c) => c.behavior_id), [namedPreserve.behavior_id]);
  // ...while Retires, untouched by any flag on this call, still inherits from the plan.
  assert.deepEqual(started.goal.retires, [onPlanRetire.behavior_id]);
  assert.equal(started.dropped_callouts, undefined);
});

// verifies: B-8430366d
test("idea to-goal --from-plan inherits the plan's live Preserves and Retires the same way goal start does directly", () => {
  const root = workspace();
  captureIdea(root);
  const keep = gdd(root, [
    "behavior", "capture", "--statement", "Login is SAML only.",
    "--applies-to", "src/auth/**", ]);
  const replace = gdd(root, [
    "behavior", "capture", "--statement", "Pages are stored as a single blob with no revisions.",
    "--applies-to", "src/pages/**", ]);
  const created = gdd(root, ["idea", "to-plan", "--idea", "replace-confluence", "--name", "history via idea"]);
  const path = join(root, created.plan);
  draft(path, "Workflows", "An author opens a prior revision.");
  draft(path, "Specifications", "A revision is immutable once written.");
  gdd(root, ["plan", "specify", "--plan", created.plan,
    "--preserves", keep.behavior_id, "--retires", replace.behavior_id]);

  // `idea to-goal` is a thin wrapper delegating to `goal start`
  // (`const goalFlags = new Map(context.flags)` at gdd.mjs:4129, then
  // `commands["goal start"](goalContext)` at gdd.mjs:4172): --from-plan
  // and the Preserves/Retires flags this test cares about are forwarded
  // untouched, even though idea to-goal also deletes the "idea" flag, sets
  // "from-idea", and can default or rewrite title/outcome/constraint from the
  // idea. SC-0001 claims this inheritance holds "called directly or through
  // idea to-goal"; this is the test that actually exercises the idea to-goal
  // half of that.
  const started = gdd(root, [
    "idea", "to-goal", "--idea", "replace-confluence", ...FIXTURE_NONE, "--from-plan", created.plan,
    "--title", "History via idea", "--outcome", "Prior revisions remain readable",
    "--success", "an author opens a prior revision without changing the current one",
  ]);
  assert.equal(started.ok, true, JSON.stringify(started));
  const onDisk = JSON.parse(readFileSync(join(root, ".gdd/goals", started.goal_id, "goal.json"), "utf8"));
  assert.deepEqual(onDisk.constraints.map((c) => c.behavior_id), [keep.behavior_id]);
  assert.deepEqual(onDisk.retires, [replace.behavior_id]);
});

// verifies: B-d78ab0bb
test("goal start --from-plan refuses --clear-preserves combined with --preserves, matching plan specify's own guard", () => {
  const root = workspace();
  const onPlan = gdd(root, [
    "behavior", "capture", "--statement", "Login is SAML only.",
    "--applies-to", "src/auth/**", ]);
  const created = gdd(root, ["plan", "new", "--name", "clear-and-supply", "--concept", "Pages gain immutable history."]);
  const path = join(root, created.plan);
  draft(path, "Workflows", "An author opens a prior revision.");
  draft(path, "Specifications", "A revision is immutable once written.");
  gdd(root, ["plan", "specify", "--plan", created.plan, "--preserves", onPlan.behavior_id]);

  const both = gdd(root, [
    "goal", "start", ...FIXTURE_NONE, "--from-plan", created.plan,
    "--clear-preserves", "--preserves", onPlan.behavior_id,
    "--title", "History directly", "--outcome", "Prior revisions remain readable",
    "--success", "an author opens a prior revision without changing the current one",
  ]);
  assert.equal(both.code, "invalid_value", JSON.stringify(both));
});

// verifies: B-8430366d, B-ce723ee9
test("plan emit narrowing Preserves to nothing does not make goal start's own inheritance double-report the drop", () => {
  const root = workspace();
  const doomed = gdd(root, [
    "behavior", "capture", "--statement", "The editor autosaves every thirty seconds.",
    "--applies-to", "src/editor/**", ]);
  const created = gdd(root, ["plan", "new", "--name", "emit-narrow-to-empty", "--concept", "Pages gain immutable history."]);
  const path = join(root, created.plan);
  draft(path, "Workflows", "An author opens a prior revision.");
  draft(path, "Specifications", "A revision is immutable once written.");
  gdd(root, ["plan", "specify", "--plan", created.plan, "--preserves", doomed.behavior_id]);
  gdd(root, ["behavior", "remove", "--behavior", doomed.behavior_id,
    "--reason", "the editor no longer autosaves", "--approved-by", "tester"]);

  // The plan's only Preserves entry is now stale, so this slice inherits an
  // empty Preserves set. `emitGoalFromPlan` therefore never sets a --preserves
  // flag on the inner `goal start` call (its `if (bound.preserves.length)`
  // guard), and without `planCalloutsAlreadyBound`, `goal start` would read
  // the plan's own callout directly — still carrying the stale entry, since
  // `emitGoalFromPlan` bound it with write:false and never rewrote the plan
  // document — and report the same drop twice.
  const emitted = gdd(root, [
    "plan", "emit", ...FIXTURE_NONE, "--plan", created.plan, "--title", "History",
    "--outcome", "Prior revisions remain readable",
    "--success", "an author opens a prior revision without changing the current one",
  ]);
  assert.equal(emitted.ok, true, JSON.stringify(emitted));
  assert.deepEqual(emitted.dropped_callouts, [{ behavior_id: doomed.behavior_id, callout: "preserves" }]);
  assert.deepEqual(
    emitted.changes.filter((line) => line.startsWith("!")),
    [`!preserves ${doomed.behavior_id} is retired and was not inherited`],
    JSON.stringify(emitted.changes),
  );
});

// verifies: B-ce723ee9, B-f698eb95
test("plan specify rebinds Keep to drop a behavior retired after the plan was specified", () => {
  const root = workspace();
  const keep = gdd(root, [
    "behavior", "capture", "--statement", "Login is SAML only.",
    "--applies-to", "src/auth/**", ]);
  const doomed = gdd(root, [
    "behavior", "capture", "--statement", "The editor autosaves every thirty seconds.",
    "--applies-to", "src/editor/**", ]);
  const created = gdd(root, ["plan", "new", "--name", "versions", "--concept", "Pages gain immutable history."]);
  const path = join(root, created.plan);
  draft(path, "Workflows", "An author opens a prior revision.");
  draft(path, "Specifications", "A revision is immutable once written.");
  gdd(root, [
    "plan", "specify", "--plan", created.plan,
    "--preserves", keep.behavior_id, "--preserves", doomed.behavior_id,
  ]);

  gdd(root, [
    "behavior", "remove", "--behavior", doomed.behavior_id,
    "--reason", "the editor no longer autosaves", "--approved-by", "tester",
  ]);

  // Retirement after specify is ordinary, and the plan must still emit. The
  // retired entry is dropped from what this slice inherits and named on the
  // emit; refusing here deadlocked every slice after the first, because the
  // callout is controller-owned and nothing could take the entry back out.
  const emittedOverRetired = gdd(root, [
    "plan", "emit", ...FIXTURE_NONE, "--plan", created.plan, "--title", "Early",
    "--outcome", "Prior revisions remain readable",
    "--success", "an author opens a prior revision without changing the current one",
  ]);
  assert.equal(emittedOverRetired.ok, true, JSON.stringify(emittedOverRetired));
  assert.deepEqual(emittedOverRetired.dropped_callouts,
    [{ behavior_id: doomed.behavior_id, callout: "preserves" }]);
  // plan emit says the drop out loud, as a change line, not only in the
  // structured dropped_callouts field.
  assert.ok(
    emittedOverRetired.changes.includes(`!preserves ${doomed.behavior_id} is retired and was not inherited`),
    JSON.stringify(emittedOverRetired.changes),
  );
  // The goal inherits only the behaviour still standing.
  assert.deepEqual(emittedOverRetired.created.goal.constraints.map((c) => c.behavior_id), [keep.behavior_id]);

  const rebound = gdd(root, ["plan", "specify", "--plan", created.plan, "--preserves", keep.behavior_id]);
  assert.equal(rebound.ok, true, JSON.stringify(rebound));
  assert.deepEqual(rebound.preserves, [keep.behavior_id]);
  const text = readFileSync(path, "utf8");
  assert.ok(text.includes(`> Preserves: ${keep.behavior_id}\n`), text.split("\n").slice(0, 8).join("\n"));

  const emitted = gdd(root, [
    "plan", "emit", ...FIXTURE_NONE, "--plan", created.plan, "--title", "History",
    "--outcome", "Prior revisions remain readable",
    "--success", "an author opens a prior revision without changing the current one",
  ]);
  assert.equal(emitted.ok, true, JSON.stringify(emitted));
  assert.equal(emitted.dropped_callouts, undefined);

  // Naming a retired behaviour on the flag is still a refusal: a person who
  // types it is making a mistake worth seeing, not one to quietly correct.
  const named = gdd(root, [
    "plan", "emit", ...FIXTURE_NONE, "--plan", created.plan, "--title", "Named",
    "--outcome", "Prior revisions remain readable",
    "--success", "an author opens a prior revision without changing the current one",
    "--preserves", doomed.behavior_id,
  ]);
  assert.equal(named.code, "behavior_not_active", JSON.stringify(named));
});

// verifies: B-f698eb95
test("a per-slice preserve override at plan emit does not rewrite the plan's own Keep list", () => {
  const root = workspace();
  const first = gdd(root, [
    "behavior", "capture", "--statement", "Login is SAML only.",
    "--applies-to", "src/auth/**", ]);
  const second = gdd(root, [
    "behavior", "capture", "--statement", "Sessions expire after eight hours.",
    "--applies-to", "src/auth/**", ]);
  const created = gdd(root, ["plan", "new", "--name", "versions", "--concept", "Pages gain immutable history."]);
  const path = join(root, created.plan);
  draft(path, "Workflows", "An author opens a prior revision.");
  draft(path, "Specifications", "A revision is immutable once written.");
  gdd(root, [
    "plan", "specify", "--plan", created.plan,
    "--preserves", first.behavior_id, "--preserves", second.behavior_id,
  ]);

  const emitted = gdd(root, [
    "plan", "emit", ...FIXTURE_NONE, "--plan", created.plan, "--title", "History",
    "--outcome", "Prior revisions remain readable",
    "--success", "an author opens a prior revision without changing the current one",
    "--preserves", first.behavior_id,
  ]);
  assert.equal(emitted.ok, true, JSON.stringify(emitted));
  const goal = JSON.parse(readFileSync(join(root, ".gdd/goals", emitted.goal_id, "goal.json"), "utf8"));
  const preserved = (goal.constraints || []).filter((item) => item.behavior_id).map((item) => item.behavior_id);
  assert.deepEqual(preserved, [first.behavior_id], JSON.stringify(goal.constraints));
  // The stream's Keep list belongs to the plan; one slice narrowing it must not
  // shrink what every later slice inherits.
  const text = readFileSync(path, "utf8");
  assert.ok(
    text.includes(`> Preserves: ${first.behavior_id}, ${second.behavior_id}\n`),
    text.split("\n").slice(0, 8).join("\n"),
  );
});

// verifies: B-1a5e283f
test("plan specify refuses a retired behavior where it is named, not at emit time", () => {
  const root = workspace();
  const keep = gdd(root, [
    "behavior", "capture", "--statement", "Login is SAML only.",
    "--applies-to", "src/auth/**", ]);
  const gone = gdd(root, [
    "behavior", "capture", "--statement", "The editor autosaves every thirty seconds.",
    "--applies-to", "src/editor/**", ]);
  gdd(root, [
    "behavior", "remove", "--behavior", gone.behavior_id,
    "--reason", "the editor no longer autosaves", "--approved-by", "tester",
  ]);
  const created = gdd(root, ["plan", "new", "--name", "versions", "--concept", "Pages gain immutable history."]);
  const path = join(root, created.plan);
  draft(path, "Workflows", "An author opens a prior revision.");

  const refused = gdd(root, [
    "plan", "specify", "--plan", created.plan,
    "--preserves", keep.behavior_id, "--preserves", gone.behavior_id,
  ]);
  assert.equal(refused.code, "behavior_not_active", JSON.stringify(refused));
  assert.equal(refused.details.behavior_id, gone.behavior_id);

  // Nothing is written: a refused bind must not leave the plan half-bound.
  const text = readFileSync(path, "utf8");
  assert.ok(!text.includes("> Preserves:"), text.split("\n").slice(0, 8).join("\n"));
  assert.ok(text.includes("> Status: Planning"));

  const retired = gdd(root, ["plan", "specify", "--plan", created.plan, "--retires", gone.behavior_id]);
  assert.equal(retired.code, "behavior_not_active", JSON.stringify(retired));
});

// verifies: B-ce723ee9
test("plan emit drops a retired Retires entry the same way it drops a retired Preserves one, and still refuses one named on the flag", () => {
  const root = workspace();
  const keep = gdd(root, ["behavior", "capture", "--statement", "Login is SAML only.",
    "--applies-to", "src/auth/**"]);
  const doomed = gdd(root, ["behavior", "capture", "--statement", "Pages are stored as a single blob with no revisions.",
    "--applies-to", "src/pages/**"]);
  const created = gdd(root, ["plan", "new", "--name", "retires-drop", "--concept", "Pages gain immutable history."]);
  const path = join(root, created.plan);
  draft(path, "Workflows", "An author opens a prior revision.");
  draft(path, "Specifications", "A revision is immutable once written.");
  gdd(root, ["plan", "specify", "--plan", created.plan, "--preserves", keep.behavior_id, "--retires", doomed.behavior_id]);

  gdd(root, ["behavior", "remove", "--behavior", doomed.behavior_id,
    "--reason", "pages already gained history", "--approved-by", "tester"]);

  const emitted = gdd(root, [
    "plan", "emit", ...FIXTURE_NONE, "--plan", created.plan, "--title", "History",
    "--outcome", "Prior revisions remain readable",
    "--success", "an author opens a prior revision without changing the current one",
  ]);
  assert.equal(emitted.ok, true, JSON.stringify(emitted));
  assert.deepEqual(emitted.dropped_callouts, [{ behavior_id: doomed.behavior_id, callout: "retires" }]);
  assert.ok(
    emitted.changes.includes(`!retires ${doomed.behavior_id} is retired and was not inherited`),
    JSON.stringify(emitted.changes),
  );
  assert.deepEqual(emitted.created.goal.retires, undefined);

  const rebound = gdd(root, ["plan", "specify", "--plan", created.plan]);
  assert.equal(rebound.ok, true, JSON.stringify(rebound));
  assert.deepEqual(rebound.dropped_callouts, [{ behavior_id: doomed.behavior_id, callout: "retires" }]);
  assert.deepEqual(rebound.retires, []);

  // Naming the retired behaviour on --retires directly is still a mistake
  // worth seeing, the same as it is for --preserves.
  const named = gdd(root, [
    "plan", "emit", ...FIXTURE_NONE, "--plan", created.plan, "--title", "Named",
    "--outcome", "Prior revisions remain readable",
    "--success", "an author opens a prior revision without changing the current one",
    "--retires", doomed.behavior_id,
  ]);
  assert.equal(named.code, "behavior_not_active", JSON.stringify(named));
});

// verifies: B-ce723ee9
test("plan to-goal drops a retired callout entry too, with no change line — of the two emitGoalFromPlan wrappers, only plan emit narrates one", () => {
  const root = workspace();
  const doomed = gdd(root, ["behavior", "capture", "--statement", "Pages are stored as a single blob with no revisions.",
    "--applies-to", "src/pages/**"]);
  const created = gdd(root, ["plan", "new", "--name", "to-goal-drop", "--concept", "Pages gain immutable history."]);
  const path = join(root, created.plan);
  draft(path, "Workflows", "An author opens a prior revision.");
  draft(path, "Specifications", "A revision is immutable once written.");
  gdd(root, ["plan", "specify", "--plan", created.plan, "--retires", doomed.behavior_id]);
  gdd(root, ["behavior", "remove", "--behavior", doomed.behavior_id,
    "--reason", "pages already gained history", "--approved-by", "tester"]);

  const converted = gdd(root, [
    "plan", "to-goal", ...FIXTURE_NONE, "--plan", created.plan,
    "--outcome", "Prior revisions remain readable",
    "--success", "an author opens a prior revision without changing the current one",
  ]);
  assert.equal(converted.ok, true, JSON.stringify(converted));
  assert.deepEqual(converted.dropped_callouts, [{ behavior_id: doomed.behavior_id, callout: "retires" }]);
  assert.ok(
    !converted.changes.some((line) => line.startsWith("!")),
    JSON.stringify(converted.changes),
  );
});

// verifies: B-ce723ee9
test("plan specify filters a retired entry out of a callout it rewrites even when no flag names it again", () => {
  const root = workspace();
  const keep = gdd(root, ["behavior", "capture", "--statement", "Login is SAML only.",
    "--applies-to", "src/auth/**"]);
  const doomed = gdd(root, ["behavior", "capture", "--statement", "The editor autosaves every thirty seconds.",
    "--applies-to", "src/editor/**"]);
  const created = gdd(root, ["plan", "new", "--name", "silent-filter", "--concept", "Pages gain immutable history."]);
  const path = join(root, created.plan);
  draft(path, "Workflows", "An author opens a prior revision.");
  gdd(root, ["plan", "specify", "--plan", created.plan,
    "--preserves", keep.behavior_id, "--preserves", doomed.behavior_id]);
  assert.ok(readFileSync(path, "utf8").includes(`> Preserves: ${keep.behavior_id}, ${doomed.behavior_id}`));

  gdd(root, ["behavior", "remove", "--behavior", doomed.behavior_id,
    "--reason", "the editor no longer autosaves", "--approved-by", "tester"]);

  // No --preserves at all this time - the filter, not a replacement, has to
  // do the work of dropping the retired entry from the callout being rewritten.
  const rebound = gdd(root, ["plan", "specify", "--plan", created.plan]);
  assert.equal(rebound.ok, true, JSON.stringify(rebound));
  assert.deepEqual(rebound.preserves, [keep.behavior_id]);
  assert.deepEqual(rebound.dropped_callouts, [{ behavior_id: doomed.behavior_id, callout: "preserves" }]);
  assert.ok(readFileSync(path, "utf8").includes(`> Preserves: ${keep.behavior_id}\n`));
});

// verifies: B-54692f67
test("plan specify can clear the Retires callout too, and clearing conflicts with supplying --retires", () => {
  const root = workspace();
  const doomed = gdd(root, ["behavior", "capture", "--statement", "Pages are stored as a single blob with no revisions.",
    "--applies-to", "src/pages/**"]);
  const created = gdd(root, ["plan", "new", "--name", "clearing-retires", "--concept", "Pages gain history."]);
  const path = join(root, created.plan);
  draft(path, "Workflows", "An author opens a prior revision.");
  draft(path, "Specifications", "A revision is immutable once written.");
  gdd(root, ["plan", "specify", "--plan", created.plan, "--retires", doomed.behavior_id]);
  assert.ok(readFileSync(path, "utf8").includes(`> Retires: ${doomed.behavior_id}`));

  const cleared = gdd(root, ["plan", "specify", "--plan", created.plan, "--clear-retires"]);
  assert.equal(cleared.ok, true, JSON.stringify(cleared));
  assert.deepEqual(cleared.retires, []);
  assert.equal(readFileSync(path, "utf8").includes("> Retires:"), false);

  const both = gdd(root, ["plan", "specify", "--plan", created.plan,
    "--clear-retires", "--retires", doomed.behavior_id]);
  assert.equal(both.code, "invalid_value", JSON.stringify(both));
});

/**
 * A stream plan's promises belong to the stream, not to every slice it emits.
 * Both defects these cover had the same shape: the plan or the idea forced its
 * whole callout onto each goal, with no way to say "not this slice" and no way
 * to take an entry back out once a slice had already retired what it named.
 */

// verifies: B-54692f67
test("plan specify can clear a callout, not only replace it with a non-empty set", () => {
  const root = workspace();
  const keep = gdd(root, ["behavior", "capture", "--statement", "Login is SAML only.",
    "--applies-to", "src/auth/**"]);
  const created = gdd(root, ["plan", "new", "--name", "clearing", "--concept", "Pages gain history."]);
  const path = join(root, created.plan);
  draft(path, "Workflows", "An author opens a prior revision.");
  draft(path, "Specifications", "A revision is immutable once written.");
  gdd(root, ["plan", "specify", "--plan", created.plan, "--preserves", keep.behavior_id]);
  assert.ok(readFileSync(path, "utf8").includes(`> Preserves: ${keep.behavior_id}`));

  const cleared = gdd(root, ["plan", "specify", "--plan", created.plan, "--clear-preserves"]);
  assert.equal(cleared.ok, true, JSON.stringify(cleared));
  assert.deepEqual(cleared.preserves, []);
  assert.equal(readFileSync(path, "utf8").includes("> Preserves:"), false);

  // Saying both things at once is a refusal, not a precedence rule.
  const both = gdd(root, ["plan", "specify", "--plan", created.plan,
    "--clear-preserves", "--preserves", keep.behavior_id]);
  assert.equal(both.code, "invalid_value", JSON.stringify(both));
});

// verifies: B-4ef1f502
test("a slice can decline one inherited idea constraint and keep the rest", () => {
  const root = workspace();
  const idea = gdd(root, ["idea", "capture", "--title", "refuse a completed goal",
    "--need", "Refusing a completed goal should undo its work",
    "--constraint", "Reversal is scoped to paths this goal alone touched",
    "--constraint", "Login is SAML only",
    "--constraint", "Every write is audited"]);
  assert.equal(idea.ok, true, JSON.stringify(idea));
  const first = gdd(root, ["idea", "to-goal", "--idea", idea.idea_id,
    "--title", "Slice one", "--outcome", "The audit exemption lands",
    "--success", "a cancelled goal reports its predicates inapplicable",
    "--without-constraint", "Reversal is scoped"]);
  assert.equal(first.ok, true, JSON.stringify(first));
  // The one named is gone; the two it never mentioned are untouched.
  const firstGoal = JSON.parse(readFileSync(join(root, ".gdd/goals", first.goal_id, "goal.json"), "utf8"));
  assert.deepEqual(firstGoal.constraints.map((c) => c.statement),
    ["Login is SAML only", "Every write is audited"]);

  // The idea still carries all three: a per-slice decline changes what one goal
  // inherits and never edits the stream's own record.
  const stored = JSON.parse(readFileSync(join(root, ".gdd/ideas", idea.idea_id, "idea.json"), "utf8"));
  assert.equal(stored.constraints.length, 3, JSON.stringify(stored.constraints));

  const missing = gdd(root, ["idea", "to-goal", "--idea", idea.idea_id,
    "--title", "Slice two", "--outcome", "Something else lands",
    "--success", "it responds", "--without-constraint", "nothing says this"]);
  assert.equal(missing.code, "no_such_constraint", JSON.stringify(missing));

  const several = gdd(root, ["idea", "to-goal", "--idea", idea.idea_id,
    "--title", "Slice three", "--outcome", "Something else lands",
    "--success", "it responds", "--without-constraint", "is"]);
  assert.equal(several.code, "ambiguous_constraint", JSON.stringify(several));
});

// verifies: B-4ef1f502, B-8430366d
test("with no per-slice flags a plan and an idea hand over what they always did", () => {
  const root = workspace();
  const keep = gdd(root, ["behavior", "capture", "--statement", "Login is SAML only.",
    "--applies-to", "src/auth/**"]);
  const idea = gdd(root, ["idea", "capture", "--title", "immutable history",
    "--need", "Pages gain immutable history",
    "--constraint", "History is append-only",
    "--constraint", "Every write is audited"]);
  assert.equal(idea.ok, true, JSON.stringify(idea));
  const created = gdd(root, ["idea", "to-plan", "--idea", idea.idea_id]);
  const path = join(root, created.plan);
  draft(path, "Workflows", "An author opens a prior revision.");
  draft(path, "Specifications", "A revision is immutable once written.");
  gdd(root, ["plan", "specify", "--plan", created.plan, "--preserves", keep.behavior_id]);

  const emitted = gdd(root, ["plan", "emit", ...FIXTURE_NONE, "--plan", created.plan, "--title", "History",
    "--outcome", "Prior revisions remain readable",
    "--success", "an author opens a prior revision without changing the current one"]);
  assert.equal(emitted.ok, true, JSON.stringify(emitted));
  // Both idea constraints inherited, plus the plan's Keep as a bound constraint.
  const goal = JSON.parse(readFileSync(join(root, ".gdd/goals", emitted.goal_id, "goal.json"), "utf8"));
  const statements = goal.constraints.map((c) => c.statement);
  assert.ok(statements.includes("History is append-only"), JSON.stringify(statements));
  assert.ok(statements.includes("Every write is audited"), JSON.stringify(statements));
  assert.equal(goal.constraints.some((c) => c.behavior_id === keep.behavior_id), true);
  assert.equal(emitted.dropped_callouts, undefined);
});
