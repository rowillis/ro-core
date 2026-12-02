// Process designer: Rodney Willis
import { fixtureDir } from "./fixture-temp.mjs";
import { FIXTURE_NONE, controller, processRoot, gdd, workspace, GOAL, IDEA, IDEA_NOW, fixtureDefectBehavior, startGoal, draft, DEFAULT_LADDER, emptyHome, fakeCliPath } from "./gdd-fixture.mjs";
import { fixtureControllerArgs } from "./session-fixture.mjs";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, closeSync, ftruncateSync, openSync, symlinkSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { validateAgainst } from "../lib/schema.mjs";
import { WORK_HEADING, WORK_STUB, parsePlan, planApprovalState } from "../lib/plans.mjs";
import { repoKind } from "../lib/bundle.mjs";
import { narrowBehaviorOverlap } from "../lib/narrowing.mjs";

// verifies: B-f03835e5
test("a plan is drafted in three levels before it becomes a goal", () => {
  const root = workspace();
  const created = gdd(root, [
    "plan", "new",
    "--name", "token exchange authentication for the API",
    "--concept", "Services should exchange short-lived tokens instead of sharing a static secret.",
  ], { now: "2026-08-11T09:00:00Z" });
  assert.equal(created.ok, true);
  assert.equal(created.plan, ".gdd/plans/2026-08-token-exchange-authentication-for-the-api.md");
  assert.equal(created.title, "Token Exchange Authentication for the API");

  const path = join(root, created.plan);
  const document = readFileSync(path, "utf8");
  assert.equal(document.startsWith("Plan: Token Exchange Authentication for the API\n====="), true);
  assert.equal(document.includes("> Status: Planning"), true);
  assert.equal(document.includes("Services should exchange short-lived tokens"), true);

  // A second plan of the same name in the same month would overwrite the first.
  const again = gdd(root, ["plan", "new", "--name", "token exchange authentication for the API", "--concept", "x"], { now: "2026-08-11T10:00:00Z" });
  assert.equal(again.code, "duplicate_plan");

  // Detail written over a journey nobody agreed to is detail nobody agreed to.
  const early = gdd(root, ["plan", "specify", "--plan", created.plan]);
  assert.equal(early.ok, false);
  assert.equal(early.code, "workflows_not_drafted");

  draft(path, "Workflows", "A caller asks the broker for a token, then presents it to the callee.\n\n```mermaid\nflowchart LR\n  Caller --> Broker --> Callee\n```");
  const specifying = gdd(root, ["plan", "specify", "--plan", "2026-08-token-exchange-authentication-for-the-api"]);
  assert.equal(specifying.ok, true);
  assert.equal(readFileSync(path, "utf8").includes("> Status: Specifying"), true);
  assert.equal(gdd(root, ["plans"]).plans[0].status, "Specifying");

  const unspecified = gdd(root, ["plan", "to-goal", ...FIXTURE_NONE, "--plan", created.plan, "--outcome", "o", "--success", "s"]);
  assert.equal(unspecified.code, "plan_not_drafted");
  assert.equal(unspecified.details.section, "Specifications");

  // A heading inside a fence is sample text, not a section boundary.
  draft(path, "Specifications", "Tokens are ES256 JWTs that expire in ten minutes.\n\n```\n## not a section\n```");
  const listed = gdd(root, ["plans"]);
  assert.deepEqual(listed.plans[0].drafted, ["concept", "workflows", "specifications"]);

  const converted = gdd(root, [
    "plan", "to-goal", ...FIXTURE_NONE, "--plan", created.plan,
    "--outcome", "no service holds a static shared secret",
    "--success", "every service call carries a token that expires within ten minutes",
  ]);
  assert.equal(converted.ok, true);
  // The goal takes its identifier from the plan it came from, cut between words.
  assert.match(converted.goal_id, /^GOAL-\d{4}-\d{2}-token-exchange-authentication-for-the$/);
  assert.equal(
    JSON.parse(readFileSync(join(root, ".gdd/goals", converted.goal_id, "goal.json"), "utf8")).title,
    "Token Exchange Authentication for the API",
  );

  const stamped = readFileSync(path, "utf8");
  assert.equal(stamped.includes("> Status: Converted"), true);
  assert.equal(stamped.includes(`> Goal: ${converted.goal_id}`), true);
  assert.equal(gdd(root, ["plan", "to-goal", ...FIXTURE_NONE, "--plan", created.plan, "--outcome", "o", "--success", "s"]).code, "plan_converted");

  // plan to-goal funnels into the same root check and stamping as goal start —
  // CON-0017/CON-0018 sit right next to this path, so it is worth its own proof
  // that the funnel was not accidentally bypassed.
  const convertedGoal = JSON.parse(readFileSync(join(root, ".gdd/goals", converted.goal_id, "goal.json"), "utf8"));
  assert.equal(convertedGoal.certification_required, true);
  assert.equal(convertedGoal.origin.plan, created.plan);
});

// verifies: B-c27a79f0
test("gdd plans --plan returns one plan's full section bodies alongside its metadata; bare plans and --history are unchanged", () => {
  const root = workspace();
  const created = gdd(root, [
    "plan", "new", "--name", "token exchange", "--concept", "Short-lived tokens instead of a shared secret.",
  ], { now: "2026-08-11T09:00:00Z" });
  const path = join(root, created.plan);
  draft(path, "Workflows", "A caller asks the broker for a token.");

  // `gdd()` overwrites a parsed payload's own `status` key with the spawned
  // process's exit code (see its definition above), which this command's
  // response also happens to name `status` — so that field is proven
  // correct at the source (parsePlan, already covered) rather than through
  // this harness.
  const detail = gdd(root, ["plans", "--plan", created.plan]);
  assert.equal(detail.plan, created.plan);
  assert.equal(detail.title, "Token Exchange");
  assert.deepEqual(detail.drafted, ["concept", "workflows"]);
  assert.match(detail.sections.concept.body, /Short-lived tokens instead of a shared secret\./);
  assert.match(detail.sections.workflows.body, /A caller asks the broker for a token\./);
  assert.equal(detail.sections.specifications.drafted, false);

  // The bare stem under .gdd/plans/, without the .md extension, also resolves.
  const byStem = gdd(root, ["plans", "--plan", "2026-08-token-exchange"]);
  assert.equal(byStem.plan, created.plan);

  const missing = gdd(root, ["plans", "--plan", "no-such-plan"]);
  assert.equal(missing.ok, false);
  assert.equal(missing.code, "unknown_plan");

  // Bare `plans` and `plans --history` are unaffected by the new flag's path.
  const bare = gdd(root, ["plans"]);
  assert.equal(bare.plans.length, 1);
  assert.equal(bare.plans[0].sections, undefined, "the list mapper must not start leaking full section bodies");
  const history = gdd(root, ["plans", "--history"]);
  assert.equal(history.history, true);
});

// verifies: B-df19dd19
test("gdd plans --plan carries the idea's title and each preserved or retired behavior's statement, so the plan screen need not show identifiers alone", () => {
  const root = workspace();
  const idea = gdd(root, ["idea", "capture", "--title", "behaviors support outcomes", "--need", "Behaviors should name the outcome they serve"]);
  assert.equal(idea.ok, true, JSON.stringify(idea));
  const created = gdd(root, ["plan", "new", "--name", "outcomes stream", "--idea", idea.idea_id]);
  assert.equal(created.ok, true, JSON.stringify(created));
  const behavior = (statement) => {
    const captured = gdd(root, ["behavior", "capture", "--statement", statement, "--applies-to", "src/fixture.ts"]);
    assert.equal(captured.ok, true, JSON.stringify(captured));
    return captured.behavior_id;
  };
  const kept = behavior("A kept rule still holds once the stream lands.");
  const retired = behavior("A retired rule stops holding once the stream lands.");
  // A parked idea is left out of the in-flight ideas read, so only this
  // response can name it on the plan screen.
  assert.equal(gdd(root, ["idea", "park", "--idea", idea.idea_id, "--reason", "parked to prove the title still reads"]).ok, true);
  // Hand-edited callouts: B-00000000 has no record, and not-a-behavior is no
  // identifier at all, so neither is given a description.
  const path = join(root, created.plan);
  writeFileSync(path, readFileSync(path, "utf8").replace("> Idea:", `> Preserves: ${kept}, B-00000000, not-a-behavior\n> Retires: ${retired}\n> Idea:`));

  const detail = gdd(root, ["plans", "--plan", created.plan]);
  assert.equal(detail.ok, true, JSON.stringify(detail));
  assert.deepEqual(detail.preserves, [kept, "B-00000000", "not-a-behavior"]);
  assert.deepEqual(detail.references, {
    [idea.idea_id]: { title: "behaviors support outcomes" },
    [kept]: { statement: "A kept rule still holds once the stream lands." },
    [retired]: { statement: "A retired rule stops holding once the stream lands." },
  });

  // --text resolves descriptions through its own catalog and gains no block.
  const text = spawnSync(process.execPath, [controller, "--workspace", root, "plans", "--plan", created.plan, "--text"], { encoding: "utf8" });
  assert.equal(text.status, 0, text.stderr);
  assert.doesNotMatch(text.stdout, /^\s*references:/m);
  assert.match(text.stdout, /A kept rule still holds once the stream lands\./);
});

// verifies: B-48db3341, B-788c8b46
test("a plan drawn from an idea promotes that idea when it becomes a goal", () => {
  const root = workspace();
  gdd(root, [
    "idea", "capture", "--title", "onboarding drop-off",
    "--need", "New teams abandon setup at the credentials step",
    "--outcome", "A new team reaches a first successful call without help",
  ], IDEA_NOW);
  const created = gdd(root, ["idea", "to-plan", "--idea", IDEA], IDEA_NOW);
  assert.equal(created.plan, ".gdd/plans/2026-08-onboarding-drop-off.md");
  assert.equal(created.idea.event.type, "idea.planned");

  const path = join(root, created.plan);
  const document = readFileSync(path, "utf8");
  assert.equal(document.includes(`> Idea: ${IDEA}`), true);
  assert.equal(document.includes("New teams abandon setup at the credentials step"), true);

  draft(path, "Workflows", "A new team signs up, issues a credential, and makes a first call.");
  draft(path, "Specifications", "The credential endpoint returns a scoped key; the funnel is measured per step.");
  gdd(root, ["plan", "specify", "--plan", created.plan]);
  const converted = gdd(root, [
    "plan", "to-goal", ...FIXTURE_NONE, "--plan", created.plan,
    "--outcome", "a new team reaches a first successful call unaided",
    "--success", "median time to a first successful call is under ten minutes",
  ]);
  assert.equal(converted.ok, true);

  // The idea records the goal and stays open: the remainder is still peelable.
  const idea = JSON.parse(readFileSync(join(root, ".gdd/ideas", IDEA, "idea.json"), "utf8"));
  assert.equal(idea.status, "open");
  assert.deepEqual(idea.goal_ids, [converted.goal_id]);
  assert.ok(idea.plan_ids.includes(created.plan));
  const origin = JSON.parse(readFileSync(join(root, ".gdd/goals", converted.goal_id, "goal.json"), "utf8")).origin;
  assert.equal(origin.idea_id, IDEA);
  assert.equal(origin.plan, created.plan);

  // A second stream from the same idea is a differently named plan, not a refusal.
  const second = gdd(root, ["idea", "to-plan", "--idea", IDEA, "--name", "credentials recovery"], IDEA_NOW);
  assert.equal(second.ok, true);
  assert.equal(second.plan, ".gdd/plans/2026-08-credentials-recovery.md");
});

// verifies: B-9530f83c
test("an idea goes straight to a goal only when it names the open defect it fixes", () => {
  const root = workspace();
  gdd(root, [
    "idea", "capture", "--title", "onboarding drop-off",
    "--need", "New teams abandon setup at the credentials step",
  ], IDEA_NOW);

  // The shortcut this idea itself exists to close: naming nothing checkable
  // used to succeed silently. It refuses now, naming both legitimate roots.
  const bare = gdd(root, [
    "idea", "to-goal", "--idea", IDEA,
    "--outcome", "a new team reaches a first successful call unaided",
    "--success", "median time to a first successful call is under ten minutes",
  ]);
  assert.equal(bare.ok, false);
  assert.equal(bare.code, "missing_root");
  assert.equal(readdirSync(join(root, ".gdd/goals")).length, 0);

  // The door the idea's own wording reopens: a real, currently-true defect.
  const defect = gdd(root, [
    "behavior", "capture", "--statement", "Setup asks for credentials before explaining why.",
    "--applies-to", "src/onboarding/**", "--defect", "new teams abandon setup at this exact step",
  ]);
  const emitted = gdd(root, [
    "idea", "to-goal", "--idea", IDEA,
    "--outcome", "a new team reaches a first successful call unaided",
    "--success", "median time to a first successful call is under ten minutes",
    ...FIXTURE_NONE, "--from-defect", defect.behavior_id,
  ]);
  assert.equal(emitted.ok, true, JSON.stringify(emitted));
  assert.equal(emitted.event.type, "idea.goal-created");

  // The shortcut records the same provenance the plan route does: no plan
  // document exists, and the goal still names the idea it came from and the
  // defect it fixes. The idea stays open so later slices can still be planned.
  assert.equal(readdirSync(join(root, ".gdd/plans")).length, 0);
  const idea = JSON.parse(readFileSync(join(root, ".gdd/ideas", IDEA, "idea.json"), "utf8"));
  assert.equal(idea.status, "open");
  assert.deepEqual(idea.goal_ids, [emitted.goal.goal_id]);
  const goal = JSON.parse(readFileSync(join(root, ".gdd/goals", emitted.goal.goal_id, "goal.json"), "utf8"));
  assert.equal(goal.origin.idea_id, IDEA);
  assert.equal(goal.origin.defect_behavior_id, defect.behavior_id);
  assert.equal(goal.certification_required, true);
});

// verifies: B-5afc877c
test("idea to-plan refuses without an idea rather than writing an unlinked plan", () => {
  const root = workspace();
  // `plan new` alone is satisfied by a name and a concept, so an idea-to-plan
  // that stopped resolving --idea would quietly produce a plan claiming an
  // origin it does not have.
  const refused = gdd(root, ["idea", "to-plan", "--name", "orphan", "--concept", "no idea behind this"]);
  assert.equal(refused.ok, false);
  assert.equal(refused.code, "missing_argument");
  assert.equal(readdirSync(join(root, ".gdd/plans")).length, 0);
});

// verifies: B-f9ceb140
test("a renamed command refuses and names its replacement", () => {
  const root = workspace();
  for (const [was, replacement] of [
    [["idea", "promote", "--idea", IDEA], "idea to-goal"],
    [["plan", "convert", "--plan", "2026-08-anything.md"], "plan to-goal"],
  ]) {
    const refused = gdd(root, was);
    assert.equal(refused.ok, false);
    assert.equal(refused.code, "renamed_command");
    assert.equal(refused.details.replacement, replacement);
    assert.equal(refused.details.was, was.slice(0, 2).join(" "));
    // The old spelling is refused, not quietly honoured: nothing was written.
    assert.equal(refused.status, 1);
  }
  assert.equal(readdirSync(join(root, ".gdd/plans")).length, 0);
  assert.equal(readdirSync(join(root, ".gdd/goals")).length, 0);
});

// verifies: B-0abfa70f, B-1d2d9ff1
test("every snapshot is written with a readable projection of itself", () => {
  const root = workspace();
  startGoal(root);
  const document = join(root, `.gdd/goals/${GOAL}/goal.md`);
  const first = readFileSync(document, "utf8");
  assert.equal(first.startsWith(`Goal: Ship the rate limiter (${GOAL})\n`), true);
  assert.equal(first.includes("| abusive clients receive 429 within three requests (SC-0001) |"), true);
  assert.equal(first.includes("Do not edit"), true);

  // The projection follows the state rather than lagging behind it, and it
  // states facts the snapshot only implies through the graph.
  gdd(root, ["work", "add", "--title", "Implement token bucket", "--satisfies", "SC-0001"]);
  gdd(root, ["work", "start", "--node", "WORK-0001"]);
  const updated = readFileSync(document, "utf8");
  assert.equal(updated.startsWith(`Goal: Ship the rate limiter (${GOAL})\n`), true);
  assert.equal(updated.includes("| Implement token bucket (WORK-0001) |"), true);
  assert.equal(updated.includes("WORK_0001 -->|satisfies| SC_0001"), true);
  assert.match(updated, /\| abusive clients receive 429 within three requests \(SC-0001\).*\| Implement token bucket \(WORK-0001\)/);

  // A dry run writes neither the snapshot nor the projection.
  gdd(root, ["work", "add", "--title", "Add a burst allowance", "--dry-run"]);
  assert.equal(readFileSync(document, "utf8"), updated);

  // A deleted or edited projection is rebuilt from state, and rebuilding is not
  // a state change: no event is appended and nothing else moves.
  writeFileSync(document, "someone edited this by hand\n");
  const events = readFileSync(join(root, `.gdd/goals/${GOAL}/events.jsonl`), "utf8");
  const rendered = gdd(root, ["render"]);
  assert.deepEqual(rendered.written, [`.gdd/goals/${GOAL}/goal.md`]);
  assert.equal(readFileSync(document, "utf8"), updated);
  assert.equal(readFileSync(join(root, `.gdd/goals/${GOAL}/events.jsonl`), "utf8"), events);
});

// verifies: B-54900ab2
test("an idea is projected beside its snapshot too", () => {
  const root = workspace();
  gdd(root, [
    "idea", "capture", "--title", "onboarding drop-off",
    "--need", "New teams abandon setup at the credentials step",
    "--signal", "62% of new workspaces stop at the credentials screen|analytics/funnel|strong",
  ], IDEA_NOW);
  const document = join(root, ".gdd/ideas", IDEA, "idea.md");
  const captured = readFileSync(document, "utf8");
  assert.equal(captured.startsWith(`Idea: onboarding drop-off (${IDEA})\n`), true);
  assert.equal(captured.includes("New teams abandon setup at the credentials step"), true);
  assert.equal(captured.includes(`| 62% of new workspaces stop at the credentials screen (SIG-0001) in onboarding drop-off (${IDEA}) | strong | analytics/funnel |`), true);
  assert.equal(captured.includes("> Revision: 1"), true);

  gdd(root, ["idea", "refine", "--idea", IDEA, "--risk", "shortening the flow could weaken key hygiene"]);
  const refined = readFileSync(document, "utf8");
  assert.equal(refined.includes("> Revision: 2"), true);
  assert.equal(refined.includes("- shortening the flow could weaken key hygiene"), true);
});

// verifies: B-92068e6f
test("idea refine answers for every lifecycle status, not just open", () => {
  const root = workspace();
  gdd(root, ["idea", "capture", "--title", "Promoted probe", "--need", "a need long enough to validate"], IDEA_NOW);
  gdd(root, ["idea", "to-goal", "--idea", "promoted-probe",
    "--outcome", "The probe outcome is observable and stated plainly",
    "--success", "the probe criterion is measurable",
    ...FIXTURE_NONE, "--from-defect", fixtureDefectBehavior(root)], IDEA_NOW);

  // Emitting a goal is not a freeze. The idea is still the remainder, and
  // stays open, so later learning still lands on it.
  const refined = gdd(root, ["idea", "refine", "--idea", "promoted-probe",
    "--question", "did anything change after the goal existed?"], IDEA_NOW);
  assert.equal(refined.ok, true, JSON.stringify(refined));
  const record = JSON.parse(readFileSync(join(root, ".gdd/ideas/IDEA-2026-08-promoted-probe/idea.json"), "utf8"));
  assert.equal(record.status, "open");
  assert.equal(record.revision, 2);
  assert.equal(record.goal_ids.length, 1);

  // A parked idea can be reopened, so saying so is actionable.
  gdd(root, ["idea", "capture", "--title", "Parked probe", "--need", "a second need long enough to validate"], IDEA_NOW);
  gdd(root, ["idea", "park", "--idea", "parked-probe", "--reason", "later"], IDEA_NOW);
  assert.equal(gdd(root, ["idea", "refine", "--idea", "parked-probe", "--question", "x"], IDEA_NOW).code, "idea_not_open");

  // A discarded one cannot, so the refusal must not send the reader to reopen.
  gdd(root, ["idea", "capture", "--title", "Discarded probe", "--need", "a third need long enough to validate"], IDEA_NOW);
  gdd(root, ["idea", "discard", "--idea", "discarded-probe", "--reason", "not wanted"], IDEA_NOW);
  const dead = gdd(root, ["idea", "refine", "--idea", "discarded-probe", "--question", "x"], IDEA_NOW);
  assert.equal(dead.code, "idea_discarded");
  assert.doesNotMatch(dead.message, /reopen it before refining/);
});

// verifies: B-412ff7b7
test("idea to-goal on a non-conforming idea writes no goal", () => {
  const root = workspace();
  const ideaId = "IDEA-2026-08-rate-limiter";
  mkdirSync(join(root, ".gdd/ideas", ideaId), { recursive: true });
  writeFileSync(join(root, ".gdd/ideas", ideaId, "idea.json"), `${JSON.stringify({
    schema_version: "1.0",
    id: ideaId,
    title: "rate limiter",
    status: "promoted",
    revision: 1,
    need: "Abusive traffic is rejected.",
    beneficiaries: [],
    desired_outcomes: ["p99 under 50ms"],
    signals: [],
    assumptions: [],
    open_questions: [],
    constraints: [],
    risks: [],
    solution_options: [],
    evaluations: [],
    specifications: [],
    promoted_goal_ids: [],
    source: "unspecified",
    next_sequences: { SIG: 1, ASM: 1, Q: 1, OPT: 1, EVAL: 1, SPEC: 1, PLAN: 1 },
    created_at: "2026-08-19T09:00:00Z",
    updated_at: "2026-08-19T09:00:00Z",
  }, null, 2)}\n`);
  writeFileSync(join(root, ".gdd/ideas", ideaId, "events.jsonl"), `${JSON.stringify({
    schema_version: "1.0", id: "EVT-000001", idea_id: ideaId, type: "idea.captured",
    timestamp: "2026-08-19T09:00:00Z", actor: "tester", operation_id: "capture-rate",
    payload: { title: "rate limiter" },
  })}\n`);

  const result = gdd(root, ["idea", "to-goal", "--idea", ideaId, "--success", "p99 under 50ms"]);
  assert.equal(result.ok, false);
  assert.equal(result.code, "schema_violation");
  assert.equal(existsSync(join(root, ".gdd/goals")), true);
  assert.equal(readdirSync(join(root, ".gdd/goals")).filter((name) => name.startsWith("GOAL-")).length, 0);
  assert.equal(JSON.parse(readFileSync(join(root, ".gdd/context.json"), "utf8")).active_goal, null);
});

// verifies: B-afe7a66c
test("init seeds .gdd/models.json with the default ladder from lib/models.mjs and never overwrites one", () => {
  const root = workspace();
  const file = join(root, ".gdd/models.json");
  assert.ok(existsSync(file), "init did not seed models.json");
  const seeded = JSON.parse(readFileSync(file, "utf8"));
  assert.equal(seeded.schema_version, "1.0");
  assert.deepEqual(seeded.roles, DEFAULT_LADDER);
  assert.deepEqual(Object.keys(seeded.roles), ["tasker", "coder", "planner", "advisor", "certifier"]);
  assert.equal(validateAgainst(processRoot, "models.schema.json", seeded, "models.json").length, 0);

  const set = gdd(root, ["models", "set", "--role", "tasker", "--rung", "grok grok-4.6 low", "--approved-by", "rodney"]);
  assert.equal(set.ok, true, JSON.stringify(set));
  const again = gdd(root, ["init"]);
  assert.equal(again.ok, true);
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")).roles.tasker, [{ provider: "grok", model: "grok-4.6", reasoning: "low" }]);
});

// verifies: B-741b00b7
test("the five policy documents each name all five roles", () => {
  for (const file of [
    "controller/model-assignment-policy.md", "interfaces/instructions.md", "capabilities/README.md",
    "controller/command-contract.md", "agents/gdd-ui-prototyper.md",
  ]) {
    const text = readFileSync(join(processRoot, file), "utf8");
    for (const role of ["tasker", "coder", "planner", "advisor", "certifier"]) {
      assert.match(text, new RegExp(`\\b${role}\\b`), `${file} does not name ${role}`);
    }
  }
});

// verifies: B-afe7a66c
test("the default ladder's model names live in lib/models.mjs and nowhere else under .gdd-controller", () => {
  const skip = (path) => {
    const norm = path.replace(/\\/g, "/");
    return norm.endsWith("lib/models.mjs") || norm.includes("/validators/") || norm.includes("/fixtures/");
  };
  const offenders = [];
  const stack = [processRoot];
  while (stack.length) {
    const dir = stack.pop();
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) { if (entry.name !== "node_modules") stack.push(path); continue; }
      if (skip(path)) continue;
      const text = readFileSync(path, "utf8");
      if (/gpt-5\.6|gpt-6|\bopus\b|\bsonnet\b|\bfable\b|grok-4|gemini-\d/i.test(text)) offenders.push(path.slice(processRoot.length));
    }
  }
  assert.deepEqual(offenders, []);
});

// verifies: B-afe7a66c, B-c268e6e9, B-15831227
test("models set replaces one role's ladder whole under approval and refuses a bad role, rung, or no approver", () => {
  const root = workspace();
  const file = join(root, ".gdd/models.json");

  const noApproval = gdd(root, ["models", "set", "--role", "certifier", "--rung", "claude fable low"]);
  assert.equal(noApproval.ok, false);
  assert.equal(noApproval.code, "missing_argument");
  const noRole = gdd(root, ["models", "set", "--role", "reviewer", "--rung", "claude fable low", "--approved-by", "rodney"]);
  assert.equal(noRole.ok, false);
  assert.equal(noRole.code, "no_such_role");
  // A model is a CLI model id: letters, digits and . _ : / + -, so the
  // bundled certify.sh can read it back from the controller's JSON without
  // a JSON parser and hand it to the provider untouched.
  for (const bad of ["claude fable", "openai gpt high", "claude fable extreme", "claude  fable low", "codex strange\"model high", "codex back\\slash high", "codex -dash high"]) {
    const malformed = gdd(root, ["models", "set", "--role", "certifier", "--rung", bad, "--approved-by", "rodney"]);
    assert.equal(malformed.ok, false, bad);
    assert.equal(malformed.code, "invalid_value", bad);
  }
  const noRung = gdd(root, ["models", "set", "--role", "certifier", "--approved-by", "rodney"]);
  assert.equal(noRung.ok, false);
  assert.equal(noRung.code, "missing_argument");
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")).roles, DEFAULT_LADDER);

  const set = gdd(root, [
    "models", "set", "--role", "certifier", "--rung", "claude fable low", "--rung", "grok grok-4.6 high", "--approved-by", "rodney",
  ]);
  assert.equal(set.ok, true, JSON.stringify(set));
  assert.equal(set.applied, true);
  assert.equal(set.approved_by, "rodney");
  const written = JSON.parse(readFileSync(file, "utf8"));
  assert.deepEqual(written.roles.certifier, [
    { provider: "claude", model: "fable", reasoning: "low" },
    { provider: "grok", model: "grok-4.6", reasoning: "high" },
  ]);
  assert.deepEqual(written.roles.coder, DEFAULT_LADDER.coder);
  // Repository configuration, not goal state: no goal event is appended.
  assert.equal(existsSync(join(root, ".gdd/goals")), true);
  assert.equal(readdirSync(join(root, ".gdd/goals")).length, 0);

  const dry = gdd(root, ["models", "set", "--role", "certifier", "--rung", "codex gpt-5.6-sol high", "--approved-by", "rodney", "--dry-run"]);
  assert.equal(dry.applied, false);
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")).roles.certifier, written.roles.certifier);

  // A real run still spells the missing flag `missing_argument`, its own
  // argument absent; the preview, which sets no ladder, asks for nobody.
  const noPerson = gdd(root, ["models", "set", "--role", "certifier", "--rung", "claude fable low"]);
  assert.equal(noPerson.ok, false);
  assert.equal(noPerson.code, "missing_argument");
  const dryNoPerson = gdd(root, ["models", "set", "--role", "certifier", "--rung", "codex gpt-5.6-sol high", "--dry-run"]);
  assert.equal(dryNoPerson.ok, true, JSON.stringify(dryNoPerson));
  assert.equal(dryNoPerson.applied, false);
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")).roles.certifier, written.roles.certifier);
  // The flag is still validated when given, on a dry run as on a real one.
  assert.equal(gdd(root, ["models", "set", "--role", "certifier", "--rung", "claude fable low",
    "--approved-by", "   ", "--dry-run"]).code, "human_authorization_required");

  const shown = gdd(root, ["models", "show"]);
  assert.equal(shown.ok, true);
  assert.deepEqual(shown.models, written);
});

// verifies: B-c304a7db
test("models resolve reports each rung's reachability from PATH, writes nothing, and refuses an unknown role or no file", () => {
  const root = workspace();
  const file = join(root, ".gdd/models.json");
  const before = readFileSync(file, "utf8");
  const bin = fakeCliPath(["codex", "grok"]);
  const env = { ...process.env, PATH: bin, HOME: emptyHome() };
  const run = (args) => {
    const result = spawnSync(process.execPath, fixtureControllerArgs([controller, "--workspace", root, ...args]), { encoding: "utf8", env });
    return { ...JSON.parse(result.stdout), status: result.status };
  };

  const resolved = run(["models", "resolve", "--role", "certifier"]);
  assert.equal(resolved.ok, true, JSON.stringify(resolved));
  assert.equal(resolved.role, "certifier");
  assert.deepEqual(resolved.rungs, [
    { provider: "claude", model: "claude-opus-5-5", reasoning: "low", reachable: false, command: null },
    { provider: "grok", model: "grok-4.6", reasoning: "high", reachable: true, command: "grok" },
    { provider: "gemini", model: "gemini-4-neon-high", reasoning: "high", reachable: false, command: null },
    { provider: "copilot", model: "claude-opus-5-5", reasoning: "high", reachable: false, command: null },
  ]);
  assert.equal(readFileSync(file, "utf8"), before);

  const noRole = run(["models", "resolve", "--role", "reviewer"]);
  assert.equal(noRole.ok, false);
  assert.equal(noRole.code, "no_such_role");
  const missingRole = run(["models", "resolve"]);
  assert.equal(missingRole.ok, false);
  assert.equal(missingRole.code, "missing_argument");

  // An empty PATH entry names the current directory on POSIX shells, and nothing on win32.
  const expectEmptyPathReachable = process.platform !== "win32";
  const cwdBin = fakeCliPath(["claude"]);
  const fromCwd = spawnSync(process.execPath, fixtureControllerArgs([controller, "--workspace", root, "models", "resolve", "--role", "certifier"]), {
    encoding: "utf8", cwd: cwdBin, env: { ...env, PATH: `${delimiter}${bin}` },
  });
  assert.deepEqual(JSON.parse(fromCwd.stdout).rungs.map((rung) => rung.reachable), [expectEmptyPathReachable, true, false, false]);
  const trailingEmpty = spawnSync(process.execPath, fixtureControllerArgs([controller, "--workspace", root, "models", "resolve", "--role", "certifier"]), {
    encoding: "utf8", cwd: cwdBin, env: { ...env, PATH: `${bin}${delimiter}` },
  });
  assert.deepEqual(JSON.parse(trailingEmpty.stdout).rungs.map((rung) => rung.reachable), [expectEmptyPathReachable, true, false, false]);
  // A directory on PATH, not a file: not reachable.
  const dirOnly = fixtureDir("gdd-dir-cli-");
  mkdirSync(join(dirOnly, "claude"));
  const notFile = spawnSync(process.execPath, fixtureControllerArgs([controller, "--workspace", root, "models", "resolve", "--role", "certifier"]), {
    encoding: "utf8", env: { ...env, PATH: `${dirOnly}${delimiter}${bin}` },
  });
  assert.deepEqual(JSON.parse(notFile.stdout).rungs.map((rung) => rung.reachable), [false, true, false, false]);

  rmSync(file);
  const unconfigured = run(["models", "resolve", "--role", "certifier"]);
  assert.equal(unconfigured.ok, false);
  assert.equal(unconfigured.code, "models_unconfigured");
  const shown = run(["models", "show"]);
  assert.equal(shown.ok, false);
  assert.equal(shown.code, "models_unconfigured");
  assert.equal(existsSync(file), false);
});

// verifies: B-afe7a66c, B-c304a7db
test("a copilot rung is legal on every role and resolves through copilot on PATH, the gh copilot download under HOME, or gh on PATH, naming the command each way", () => {
  const root = workspace();
  const resolve = (env) => {
    const result = spawnSync(process.execPath, fixtureControllerArgs([controller, "--workspace", root, "models", "resolve", "--role", "certifier"]), { encoding: "utf8", env: { ...process.env, ...env } });
    const parsed = JSON.parse(result.stdout);
    assert.equal(parsed.ok, true, result.stdout);
    return parsed.rungs;
  };
  for (const role of ["tasker", "coder", "planner", "advisor", "certifier"]) {
    const set = gdd(root, ["models", "set", "--role", role, "--rung", "copilot gpt-5.6-sol high", "--rung", "codex gpt-5.6-sol high", "--approved-by", "rodney"]);
    assert.equal(set.ok, true, JSON.stringify(set));
    assert.deepEqual(set.rungs[0], { provider: "copilot", model: "gpt-5.6-sol", reasoning: "high" });
  }
  assert.equal(validateAgainst(processRoot, "models.schema.json", JSON.parse(readFileSync(join(root, ".gdd/models.json"), "utf8")), "models.json").length, 0);
  const unknownProvider = gdd(root, ["models", "set", "--role", "certifier", "--rung", "mistral gpt-5.6-sol high", "--approved-by", "rodney"]);
  assert.equal(unknownProvider.code, "invalid_value");

  // Nothing anywhere: unreachable, no command.
  const nowhere = { PATH: fakeCliPath(["codex"]), HOME: emptyHome() };
  assert.deepEqual(resolve(nowhere)[0], { provider: "copilot", model: "gpt-5.6-sol", reasoning: "high", reachable: false, command: null });
  assert.deepEqual(resolve(nowhere)[1], { provider: "codex", model: "gpt-5.6-sol", reasoning: "high", reachable: true, command: "codex" });

  // `copilot` on PATH wins and is named as-is.
  const onPath = { PATH: fakeCliPath(["copilot", "gh"]), HOME: emptyHome() };
  assert.deepEqual(resolve(onPath)[0], { provider: "copilot", model: "gpt-5.6-sol", reasoning: "high", reachable: true, command: "copilot" });

  // The gh copilot download under HOME, named by its absolute path.
  const home = emptyHome();
  const download = join(home, ".local/share/gh/copilot/copilot");
  mkdirSync(join(home, ".local/share/gh/copilot"), { recursive: true });
  writeFileSync(download, "#!/bin/sh\necho fake\n");
  chmodSync(download, 0o755);
  assert.deepEqual(resolve({ PATH: fakeCliPath(["gh"]), HOME: home })[0], { provider: "copilot", model: "gpt-5.6-sol", reasoning: "high", reachable: true, command: download });
  // The download beats gh but not copilot on PATH.
  assert.equal(resolve({ PATH: fakeCliPath(["copilot", "gh"]), HOME: home })[0].command, "copilot");
  // A download that is not executable does not count (Windows keeps no POSIX execute bit).
  if (process.platform !== "win32") {
    chmodSync(download, 0o644);
    assert.deepEqual(resolve({ PATH: fakeCliPath([]), HOME: home })[0], { provider: "copilot", model: "gpt-5.6-sol", reasoning: "high", reachable: false, command: null });
  }
  // A directory at the download path is not a binary either.
  const dirHome = emptyHome();
  mkdirSync(join(dirHome, ".local/share/gh/copilot/copilot"), { recursive: true });
  assert.equal(resolve({ PATH: fakeCliPath([]), HOME: dirHome })[0].reachable, false);

  // `gh` on PATH alone: it downloads and runs copilot, so the command is `gh copilot`.
  assert.deepEqual(resolve({ PATH: fakeCliPath(["gh"]), HOME: emptyHome() })[0], { provider: "copilot", model: "gpt-5.6-sol", reasoning: "high", reachable: true, command: "gh copilot" });
  // No HOME at all: only PATH can answer.
  const noHome = { ...process.env, PATH: fakeCliPath(["gh"]) };
  delete noHome.HOME;
  const noHomeResult = spawnSync(process.execPath, fixtureControllerArgs([controller, "--workspace", root, "models", "resolve", "--role", "certifier"]), { encoding: "utf8", env: noHome });
  assert.equal(JSON.parse(noHomeResult.stdout).rungs[0].command, "gh copilot");
});

// verifies: B-7bbc8bd5
test("a regular file at .gdd/plans refuses plans_not_a_directory from every command that reads plans, with no stack trace", () => {
  const root = workspace();
  const captured = gdd(root, ["idea", "capture", "--title", "plans root probe", "--need", "A need long enough to pass the schema for this probe idea."]);
  assert.equal(captured.ok, true, JSON.stringify(captured));
  rmSync(join(root, ".gdd/plans"), { recursive: true, force: true });
  writeFileSync(join(root, ".gdd/plans"), "not a directory\n");
  for (const args of [["plans"], ["dashboard"], ["idea", "park", "--idea", captured.idea_id]]) {
    const argv = [controller, "--workspace", root, "--actor", "tester", ...args];
    const result = spawnSync(process.execPath, argv, { encoding: "utf8" });
    assert.doesNotMatch(result.stderr, /ENOTDIR|\n\s+at /, `${args.join(" ")} printed a stack trace:\n${result.stderr}`);
    const out = JSON.parse(result.stdout);
    assert.equal(out.ok, false, `${args.join(" ")}: ${result.stdout}`);
    assert.equal(out.code, "plans_not_a_directory", `${args.join(" ")}: ${result.stdout}`);
    assert.equal(out.details.path, join(root, ".gdd/plans"));
  }
});

// verifies: B-0eb88b94, B-03dc88cd
test("idea migrate-shape counts a .gdd/plans entry it cannot read as a file on unreadable_plans and completes", () => {
  const root = workspace();
  mkdirSync(join(root, ".gdd/plans/2026-08-a-directory.md"), { recursive: true });
  const migrated = gdd(root, ["idea", "migrate-shape"]);
  assert.equal(migrated.ok, true, JSON.stringify(migrated));
  assert.equal(migrated.unreadable_plans.length, 1, JSON.stringify(migrated));
  assert.equal(migrated.unreadable_plans[0].code, "EISDIR");
  assert.match(migrated.unreadable_plans[0].path, /2026-08-a-directory\.md$/);
});

// verifies: B-7bbc8bd5
test("an explicit --plan naming a directory refuses plan_unreadable, and plan new refuses a non-directory plans root, with no stack trace", () => {
  const root = workspace();
  mkdirSync(join(root, ".gdd/plans/x.md"), { recursive: true });
  const run = (args) => spawnSync(process.execPath, fixtureControllerArgs([controller, "--workspace", root, "--actor", "tester", ...args]), { encoding: "utf8" });
  for (const args of [["plans", "--plan", "x.md"], ["plan", "specify", "--plan", "x.md"], ["plan", "close", "--plan", "x.md"], ["plan", "drop", "--plan", "x.md", "--reason", "probe"]]) {
    const result = run(args);
    assert.doesNotMatch(result.stderr, /EISDIR|\n\s+at /, `${args.join(" ")} printed a stack trace:\n${result.stderr}`);
    const out = JSON.parse(result.stdout);
    assert.equal(out.code, "plan_unreadable", `${args.join(" ")}: ${result.stdout}`);
    assert.equal(out.details.code, "EISDIR");
  }
  rmSync(join(root, ".gdd/plans"), { recursive: true, force: true });
  writeFileSync(join(root, ".gdd/plans"), "not a directory\n");
  const created = run(["plan", "new", "--name", "probe", "--concept", "a concept for the probe"]);
  assert.doesNotMatch(created.stderr, /EEXIST|\n\s+at /, created.stderr);
  assert.equal(JSON.parse(created.stdout).code, "plans_not_a_directory", created.stdout);
});

// verifies: B-7bbc8bd5
test("a .gdd/plans directory that cannot be listed refuses plans_unreadable from readers and plan new, with no stack trace", (t) => {
  if (process.getuid?.() === 0) { t.skip("root can list a mode-000 directory"); return; }
  const root = workspace();
  const plans = join(root, ".gdd/plans");
  let env = process.env;
  if (process.platform === "win32") {
    const preload = join(root, "eacces-plans-preload.mjs");
    writeFileSync(preload, [
      `import fs from "node:fs";`,
      `import { syncBuiltinESMExports } from "node:module";`,
      `const target = ${JSON.stringify(plans.replace(/\\/g, "/"))};`,
      `const norm = (p) => String(p).replace(/\\\\/g, "/");`,
      `const deny = (syscall, path) => Object.assign(new Error("EACCES: permission denied"), { code: "EACCES", errno: -4092, syscall, path: String(path) });`,
      `const origAccess = fs.accessSync;`,
      `const origReaddir = fs.readdirSync;`,
      `fs.accessSync = (p, m) => { if (norm(p) === target) throw deny("access", p); return origAccess(p, m); };`,
      `fs.readdirSync = (p, o) => { if (norm(p) === target) throw deny("scandir", p); return origReaddir(p, o); };`,
      `syncBuiltinESMExports();`,
    ].join("\n"));
    env = { ...process.env, NODE_OPTIONS: [process.env.NODE_OPTIONS, `--import=${pathToFileURL(preload).href}`].filter(Boolean).join(" ") };
  } else chmodSync(plans, 0o000);
  try {
    for (const args of [["plans"], ["dashboard"], ["idea", "migrate-shape"], ["plan", "new", "--name", "probe", "--concept", "a concept for the probe"]]) {
      const result = spawnSync(process.execPath, fixtureControllerArgs([controller, "--workspace", root, "--actor", "tester", ...args]), { encoding: "utf8", env });
      assert.doesNotMatch(result.stderr, /EACCES|\n\s+at /, `${args.join(" ")} printed a stack trace:\n${result.stderr}`);
      const out = JSON.parse(result.stdout);
      assert.equal(out.code, "plans_unreadable", `${args.join(" ")}: ${result.stdout}`);
      assert.equal(out.details.code, "EACCES");
    }
  } finally {
    if (process.platform !== "win32") chmodSync(plans, 0o755);
  }
});

// verifies: B-7bbc8bd5, B-0eb88b94
test("a plan too large to read and a dangling-symlink plans root refuse or report cleanly, with no stack trace", () => {
  const root = workspace();
  const run = (args) => spawnSync(process.execPath, fixtureControllerArgs([controller, "--workspace", root, "--actor", "tester", ...args]), { encoding: "utf8" });
  const large = join(root, ".gdd/plans/large.md");
  const fd = openSync(large, "w");
  if (process.platform === "win32") {
    closeSync(fd);
    execFileSync("fsutil", ["sparse", "setflag", large]);
    const sparseFd = openSync(large, "r+");
    ftruncateSync(sparseFd, 2 ** 31);
    closeSync(sparseFd);
  } else {
    ftruncateSync(fd, 2 ** 31);
    closeSync(fd);
  }
  try {
    const shown = run(["plans", "--plan", "large.md"]);
    assert.doesNotMatch(shown.stderr, /\n\s+at /, shown.stderr);
    assert.equal(JSON.parse(shown.stdout).code, "plan_unreadable", shown.stdout);
    const migrated = run(["idea", "migrate-shape"]);
    assert.doesNotMatch(migrated.stderr, /\n\s+at /, migrated.stderr);
    const out = JSON.parse(migrated.stdout);
    assert.equal(out.ok, true, migrated.stdout);
    assert.equal(out.unreadable_plans.length, 1, migrated.stdout);
  } finally {
    rmSync(large, { force: true });
  }
  rmSync(join(root, ".gdd/plans"), { recursive: true, force: true });
  if (process.platform === "win32") {
    const missing = join(root, "missing");
    mkdirSync(missing, { recursive: true });
    symlinkSync(missing, join(root, ".gdd/plans"), "junction");
    rmSync(missing, { recursive: true, force: true });
  } else {
    symlinkSync(join(root, "missing"), join(root, ".gdd/plans"));
  }
  for (const args of [["plan", "new", "--name", "probe", "--concept", "a concept for the probe"], ["plans"]]) {
    const result = run(args);
    assert.doesNotMatch(result.stderr, /ENOENT|\n\s+at /, `${args.join(" ")}:\n${result.stderr}`);
    assert.equal(JSON.parse(result.stdout).code, "plans_not_a_directory", result.stdout);
  }
});

// verifies: B-7bbc8bd5
test("a .gdd/plans folder that can be listed but not searched refuses plans_unreadable from readers and plan new", (t) => {
  if (process.getuid?.() === 0) { t.skip("root ignores directory permissions"); return; }
  const root = workspace();
  const plans = join(root, ".gdd/plans");
  writeFileSync(join(plans, "x.md"), "Unreadable through this directory.\n");
  let env = process.env;
  if (process.platform === "win32") {
    const preload = join(root, "eacces-search-preload.mjs");
    writeFileSync(preload, [
      `import fs from "node:fs";`,
      `import { syncBuiltinESMExports } from "node:module";`,
      `const target = ${JSON.stringify(plans.replace(/\\/g, "/"))};`,
      `const norm = (p) => String(p).replace(/\\\\/g, "/");`,
      `const deny = (syscall, path) => Object.assign(new Error("EACCES: permission denied"), { code: "EACCES", errno: -4092, syscall, path: String(path) });`,
      `const origAccess = fs.accessSync;`,
      `fs.accessSync = (p, m) => { if (norm(p) === target && (m & fs.constants.X_OK)) throw deny("access", p); return origAccess(p, m); };`,
      `syncBuiltinESMExports();`,
    ].join("\n"));
    env = { ...process.env, NODE_OPTIONS: [process.env.NODE_OPTIONS, `--import=${pathToFileURL(preload).href}`].filter(Boolean).join(" ") };
  } else chmodSync(plans, 0o600);
  try {
    for (const args of [["plans"], ["plan", "new", "--name", "probe", "--concept", "a concept for the probe"]]) {
      const result = spawnSync(process.execPath, fixtureControllerArgs([controller, "--workspace", root, "--actor", "tester", ...args]), { encoding: "utf8", env });
      assert.doesNotMatch(result.stderr, /EACCES|\n\s+at /, `${args.join(" ")}:\n${result.stderr}`);
      const out = JSON.parse(result.stdout);
      assert.equal(out.code, "plans_unreadable", result.stdout);
      assert.equal(out.details.code, "EACCES");
    }
  } finally {
    if (process.platform !== "win32") chmodSync(plans, 0o755);
  }
});

/** A drafted plan holding the given `### Work` rows; returns its name and path. */
function approvalPlan(root, name, rows) {
  const created = gdd(root, ["plan", "new", "--name", name, "--concept", "A stream a person approves once."]);
  assert.equal(created.ok, true, JSON.stringify(created));
  const path = join(root, created.plan);
  let text = readFileSync(path, "utf8")
    .replace(/## Workflows\n\n_Not drafted yet[^\n]*\n/, "## Workflows\n\nA person reads the plan and approves it.\n")
    .replace(/_Not drafted yet — formulas[^\n]*\n/, "The specifications, in full.\n");
  const at = text.indexOf(WORK_STUB);
  assert.notEqual(at, -1, `no work stub in:\n${text}`);
  text = text.slice(0, at) + `### ${WORK_HEADING}\n\n${rows.join("\n")}\n` + text.slice(at + WORK_STUB.length + 1);
  writeFileSync(path, text);
  return { plan: created.plan, path };
}

const APPROVAL_GOAL = ["--outcome", "The approval fixture outcome.", "--success", "The approval fixture criterion is met."];

// verifies: B-56dc0ff0
test("plan approve accepts a Converted or Closed plan and still refuses a Parked or Dropped one", () => {
  const root = workspace();
  const single = approvalPlan(root, "converted then approved", ["- **Build it** — implement"]);
  const converted = gdd(root, ["plan", "to-goal", ...FIXTURE_NONE, "--plan", single.plan, ...APPROVAL_GOAL]);
  assert.equal(converted.ok, true, JSON.stringify(converted));
  assert.match(readFileSync(single.path, "utf8"), /^> Status: Converted$/m);
  const approved = gdd(root, ["plan", "approve", "--plan", single.plan, "--approved-by", "Rodney Willis"], { now: "2026-09-30T10:00:00Z" });
  assert.equal(approved.ok, true, JSON.stringify(approved));
  const text = readFileSync(single.path, "utf8");
  assert.match(text, /^> Approved-by: Rodney Willis$/m);
  assert.match(text, /^> Approved: 2026-09-30T10:00:00Z v1 sha256:[0-9a-f]{64}$/m);
  assert.equal(planApprovalState(parsePlan(text)).state, "current");

  // A stream plan that emitted a goal and was closed takes the approval, and the emitted goal takes the grant.
  const stream = approvalPlan(root, "closed then approved", ["- **Build it** — implement"]);
  const emitted = gdd(root, ["plan", "emit", ...FIXTURE_NONE, "--plan", stream.plan, "--title", "Emitted slice", ...APPROVAL_GOAL]);
  assert.equal(emitted.ok, true, JSON.stringify(emitted));
  const closed = gdd(root, ["plan", "close", "--plan", stream.plan]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.match(readFileSync(stream.path, "utf8"), /^> Status: Closed$/m);

  // Emitting, converting and specifying still refuse a Closed plan, and write nothing.
  const closedBytes = readFileSync(stream.path, "utf8");
  for (const argv of [
    ["plan", "emit", ...FIXTURE_NONE, "--plan", stream.plan, "--title", "Another slice", ...APPROVAL_GOAL],
    ["plan", "to-goal", ...FIXTURE_NONE, "--plan", stream.plan, ...APPROVAL_GOAL],
    ["plan", "specify", "--plan", stream.plan],
  ]) {
    const refused = gdd(root, argv);
    assert.equal(refused.code, "plan_closed", `${argv.slice(0, 2).join(" ")}: ${JSON.stringify(refused)}`);
    assert.equal(readFileSync(stream.path, "utf8"), closedBytes, `${argv.slice(0, 2).join(" ")} wrote a Closed plan`);
  }

  const closedApproved = gdd(root, ["plan", "approve", "--plan", stream.plan, "--approved-by", "Rodney Willis"], { now: "2026-10-22T10:00:00Z" });
  assert.equal(closedApproved.ok, true, JSON.stringify(closedApproved));
  const closedText = readFileSync(stream.path, "utf8");
  assert.match(closedText, /^> Status: Closed$/m);
  assert.match(closedText, /^> Approved-by: Rodney Willis$/m);
  assert.match(closedText, /^> Approved: 2026-10-22T10:00:00Z v1 sha256:[0-9a-f]{64}$/m);
  assert.equal(planApprovalState(parsePlan(closedText)).state, "current");
  const granted = gdd(root, ["goal", "grant", "--goal", emitted.goal_id, "--approved-by", "Rodney Willis"]);
  assert.equal(granted.ok, true, JSON.stringify(granted));

  // An undrafted section still refuses, Converted or not.
  const dead = [
    ["parked", (body) => body.replace(/^(> Status: .*)$/m, "$1\n> Disposition: Parked"), "plan_not_alive"],
    ["dropped", (body) => body.replace(/^(> Status: .*)$/m, "$1\n> Disposition: Dropped"), "plan_not_alive"],
  ];
  for (const [name, edit, code] of dead) {
    const plan = approvalPlan(root, `a ${name} plan`, ["- **Build it** — implement"]);
    const before = edit(readFileSync(plan.path, "utf8"));
    writeFileSync(plan.path, before);
    const refused = gdd(root, ["plan", "approve", "--plan", plan.plan, "--approved-by", "Rodney Willis"]);
    assert.equal(refused.code, code, `${name}: ${JSON.stringify(refused)}`);
    assert.equal(readFileSync(plan.path, "utf8"), before, `${name}: a refused approval wrote the plan`);
  }
  const bare = gdd(root, ["plan", "new", "--name", "only a concept", "--concept", "Not drafted beyond the concept"]);
  assert.equal(gdd(root, ["plan", "approve", "--plan", bare.plan, "--approved-by", "Rodney Willis"]).code, "plan_not_drafted");
  rmSync(root, { recursive: true, force: true });
});

// verifies: B-a5fb4bc7
test("an approved three-slice stream plan emits every slice with no second approval, the approval current after each", () => {
  const root = workspace();
  const stream = approvalPlan(root, "three slice stream", [
    "- **First slice work** — implement — `src/a.mjs` — slice 1",
    "- **Second slice work** — implement — slice 2",
    "- **Third slice work** — document — `docs/c.md` — slice 3",
    "- **Whichever comes next** — verify",
  ]);
  assert.equal(gdd(root, ["plan", "approve", "--plan", stream.plan, "--approved-by", "Rodney Willis"]).ok, true);
  const approval = () => gdd(root, ["plans", "--plan", stream.plan]).approval;
  const approvedDigest = readFileSync(stream.path, "utf8").match(/^> Approved: \S+ v1 (sha256:[0-9a-f]{64})$/m)[1];
  for (const slice of [1, 2, 3]) {
    const emitted = gdd(root, ["plan", "emit", ...FIXTURE_NONE, "--plan", stream.plan, "--title", `Slice ${slice}`, ...APPROVAL_GOAL,
      "--autonomous", "--approved-by", "Rodney Willis"]);
    assert.equal(emitted.ok, true, `slice ${slice}: ${JSON.stringify(emitted)}`);
    assert.equal(approval().state, "current", `slice ${slice} left the approval stale`);
    const goal = JSON.parse(readFileSync(join(root, ".gdd/goals", emitted.goal_id, "goal.json"), "utf8"));
    assert.equal(goal.authority.autonomous.plan_digest, approvedDigest, `slice ${slice}`);
  }
  // Every row is stamped now, and the approval a person gave still covers the text.
  assert.doesNotMatch(readFileSync(stream.path, "utf8"), /— slice \d/);
  rmSync(root, { recursive: true, force: true });
});

// verifies: B-a5fb4bc7
test("editing a Work row's title, capability or paths after approval makes the approval stale", () => {
  const root = workspace();
  const edits = [
    ["title", (text) => text.replace("**Build it**", "**Build something else**")],
    ["capability", (text) => text.replace("— implement —", "— document —")],
    ["paths", (text) => text.replace("`src/a.mjs`", "`src/b.mjs`")],
    ["stamped row title", (text) => text.replace("**Stamped row**", "**Stamped row, renamed**")],
    ["unrecognized row", (text) => text.replace("- **Loose row** — implement — `x` — `y`", "- **Loose row** — implement — `x` — `z`")],
  ];
  for (const [name, edit] of edits) {
    const plan = approvalPlan(root, `edited ${name}`, [
      "- **Build it** — implement — `src/a.mjs` — slice 1",
      "- **Stamped row** — verify — GOAL-2026-09-x/WORK-0001",
    ]);
    if (name === "unrecognized row") {
      // A line the reader cannot parse is hashed whole, owner segment and all.
      writeFileSync(plan.path, readFileSync(plan.path, "utf8").replace("- **Stamped row**", "- **Loose row** — implement — `x` — `y`\n- **Stamped row**"));
    }
    assert.equal(gdd(root, ["plan", "approve", "--plan", plan.plan, "--approved-by", "Rodney Willis"]).ok, true, name);
    const text = readFileSync(plan.path, "utf8");
    assert.equal(planApprovalState(parsePlan(text)).state, "current", name);
    const changed = edit(text);
    assert.notEqual(changed, text, `${name}: the edit changed nothing`);
    assert.equal(planApprovalState(parsePlan(changed)).state, "stale", name);
  }
  rmSync(root, { recursive: true, force: true });
});

// verifies: B-aad41fb0, B-0ccf1cbe, B-8321e631, B-df19dd19, B-cb76ae55, B-bec84069
test("confined plan and idea edits isolate to their own domain behaviors with zero unrelated command overlap", () => {
  const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
  if (repoKind(repoRoot).kind !== "process_source") return;

  const behaviors = new Map();
  for (const name of readdirSync(join(repoRoot, ".gdd", "behaviors"))) {
    if (!name.endsWith(".json")) continue;
    const record = JSON.parse(readFileSync(join(repoRoot, ".gdd", "behaviors", name), "utf8"));
    if (record.status === "active" && !record.defect) behaviors.set(record.id, record);
  }
  const perFile = (path) => [...behaviors.values()].filter((record) => (record.applies_to || []).some((entry) => entry === path || entry.startsWith(`${path}:`)));
  const lookup = (id) => behaviors.get(id) || null;
  const nonSlice4CommandIds = new Set(
    [...behaviors.values()]
      .filter((record) => !record.applies_to.some((entry) => entry === ".gdd-controller/commands/plans.mjs"
        || entry.startsWith(".gdd-controller/commands/plans.mjs:")
        || entry === ".gdd-controller/commands/ideas.mjs"
        || entry.startsWith(".gdd-controller/commands/ideas.mjs:"))
        && record.applies_to.some((entry) => /^\.gdd-controller\/commands\/(?!_runtime\.mjs)/.test(entry)))
      .map((record) => record.id),
  );
  assert.ok(nonSlice4CommandIds.size > 0);

  const fixture = fixtureDir("gdd-plans-ideas-isolation-");
  const git = (...args) => {
    const res = spawnSync("git", ["-C", fixture, ...args], { encoding: "utf8" });
    assert.equal(res.status, 0, `git ${args.join(" ")} failed: ${res.stderr}`);
    return res.stdout.trim();
  };
  git("init", "--quiet");
  git("config", "user.email", "tester@example.com");
  git("config", "user.name", "Tester");
  mkdirSync(join(fixture, ".gdd-controller", "commands"), { recursive: true });
  mkdirSync(join(fixture, ".gdd-controller", "lib"), { recursive: true });

  const plansOrig = readFileSync(join(processRoot, "commands", "plans.mjs"), "utf8");
  const ideasOrig = readFileSync(join(processRoot, "commands", "ideas.mjs"), "utf8");
  writeFileSync(join(fixture, ".gdd-controller", "commands", "plans.mjs"), plansOrig);
  writeFileSync(join(fixture, ".gdd-controller", "commands", "ideas.mjs"), ideasOrig);
  writeFileSync(join(fixture, ".gdd-controller", "commands", "_runtime.mjs"), readFileSync(join(processRoot, "commands", "_runtime.mjs"), "utf8"));
  writeFileSync(join(fixture, ".gdd-controller", "lib", "plan-helpers.mjs"), readFileSync(join(processRoot, "lib", "plan-helpers.mjs"), "utf8"));
  writeFileSync(join(fixture, ".gdd-controller", "lib", "plans.mjs"), readFileSync(join(processRoot, "lib", "plans.mjs"), "utf8"));
  writeFileSync(join(fixture, ".gdd-controller", "lib", "ideastore.mjs"), readFileSync(join(processRoot, "lib", "ideastore.mjs"), "utf8"));
  git("add", "-A");
  git("commit", "--quiet", "-m", "base");
  const baseCommit = git("rev-parse", "HEAD");

  const checkIsolated = (filePath, orig, needle, replacement, expectedIds, unexpectedIds = []) => {
    const edited = orig.replace(needle, replacement);
    assert.notEqual(edited, orig, `expected needle in ${filePath}`);
    writeFileSync(join(fixture, filePath), edited);
    const overlap = narrowBehaviorOverlap(fixture, baseCommit, [filePath], perFile, lookup, undefined, "worktree");
    const ids = new Set(overlap.behaviors.map((record) => record.id));
    for (const expectedId of expectedIds) assert.ok(ids.has(expectedId), `expected ${expectedId} on confined ${filePath} edit`);
    for (const unexpectedId of unexpectedIds) assert.equal(ids.has(unexpectedId), false, `unexpected overlap ${unexpectedId}`);
    assert.deepEqual([...ids].filter((id) => !behaviors.get(id).applies_to.some((entry) => entry === filePath || entry.startsWith(`${filePath}:`))), []);
    assert.deepEqual([...ids].filter((id) => nonSlice4CommandIds.has(id)), []);
    writeFileSync(join(fixture, filePath), orig);
  };

  checkIsolated(
    ".gdd-controller/commands/plans.mjs",
    plansOrig,
    'command: "plans"',
    'command: "plans", probe: true',
    ["B-0ccf1cbe", "B-f9271694"],
    ["B-8321e631", "B-cb76ae55", "B-bec84069"],
  );
  checkIsolated(
    ".gdd-controller/commands/plans.mjs",
    plansOrig,
    "a dropped plan is not prototyped",
    "a dropped plan is not prototyped isolation probe",
    ["B-8321e631"],
    ["B-0ccf1cbe", "B-cb76ae55", "B-bec84069"],
  );
  checkIsolated(
    ".gdd-controller/commands/plans.mjs",
    plansOrig,
    'const references = {};',
    'const references = { probe: undefined };',
    ["B-df19dd19"],
    ["B-0ccf1cbe", "B-8321e631", "B-cb76ae55", "B-bec84069"],
  );
  checkIsolated(
    ".gdd-controller/commands/ideas.mjs",
    ideasOrig,
    "only an open idea can be renamed",
    "only an open idea can be renamed isolation probe",
    ["B-cb76ae55"],
    ["B-0ccf1cbe", "B-8321e631", "B-bec84069"],
  );
  checkIsolated(
    ".gdd-controller/commands/ideas.mjs",
    ideasOrig,
    "already_ref_storage: true",
    "already_ref_storage: true, probe: true",
    ["B-bec84069"],
    ["B-0ccf1cbe", "B-8321e631", "B-cb76ae55"],
  );
  rmSync(fixture, { recursive: true, force: true });
});
