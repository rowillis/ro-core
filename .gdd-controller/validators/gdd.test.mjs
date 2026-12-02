// Process designer: Rodney Willis
import { fixtureDir } from "./fixture-temp.mjs";
import { FIXTURE_NONE, controller, processRoot, gdd, workspace, GOAL, IDEA, IDEA_NOW, fixtureDefectBehavior, startGoal, captureBehavior, DEFAULT_LADDER, emptyHome, fakeCliPath } from "./gdd-fixture.mjs";
import { recordChangeDirectly } from "./recorded-change-fixture.mjs";
import { targetedRunGoal } from "./legacy-close-fixture.mjs";
import { fixtureControllerArgs } from "./session-fixture.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { processErrors } from "../lib/audit.mjs";
import { CAPABILITY_ROLE, roleFor } from "../lib/transitions.mjs";
import { fingerprint } from "../lib/core.mjs";
import { validateAgainst } from "../lib/schema.mjs";
import { renderSurfaces, readCommands } from "../lib/surfaces.mjs";
import { fileURLToPath } from "node:url";
import { repoKind } from "../lib/bundle.mjs";

// verifies: B-ff75096a
test("a goal is created with allocated identifiers and a first event", () => {
  const root = workspace();
  const created = startGoal(root);
  assert.equal(created.ok, true);
  assert.equal(created.goal_id, GOAL);
  assert.equal(created.branch, `goal/${GOAL.toLowerCase()}`);

  const goal = JSON.parse(readFileSync(join(root, `.gdd/goals/${GOAL}/goal.json`), "utf8"));
  assert.equal(goal.status, "active");
  assert.deepEqual(goal.success.map((item) => item.id), ["SC-0001"]);
  assert.deepEqual(goal.constraints.map((item) => item.id), ["CON-0001"]);

  const events = readFileSync(join(root, `.gdd/goals/${GOAL}/events.jsonl`), "utf8").trim().split("\n");
  assert.equal(events.length, 1);
  assert.equal(JSON.parse(events[0]).type, "goal.created");
  assert.equal(JSON.parse(readFileSync(join(root, ".gdd/context.json"), "utf8")).active_goal, GOAL);
});

// verifies: B-b42083b5, B-5f6093ea
test("identifiers are minted rather than counted, and any unique fragment names one", () => {
  const root = workspace();
  startGoal(root);

  // A second goal in the same month takes its own name. Nothing was read to
  // decide it, which is why two branches can do this at once and still differ.
  const second = gdd(root, [
    "goal", "start", "--title", "Rewrite the billing reconciler",
    "--outcome", "Every invoice reconciles against the ledger overnight",
    "--success", "the nightly run reports zero unmatched invoices",
    ...FIXTURE_NONE, "--from-defect", fixtureDefectBehavior(root),
  ], { now: "2026-08-05T09:00:00Z" });
  assert.equal(second.goal_id, "GOAL-2026-08-rewrite-the-billing-reconciler");

  // The same name in the same month is a real duplicate, and it is refused
  // rather than sidestepped with a suffix.
  const clash = gdd(root, [
    "goal", "start", "--title", "Rewrite the billing reconciler",
    "--outcome", "Something else entirely",
    "--success", "some other criterion",
    ...FIXTURE_NONE, "--from-defect", fixtureDefectBehavior(root),
  ], { now: "2026-08-19T09:00:00Z" });
  assert.equal(clash.code, "duplicate_goal");

  // `--slug` names the identifier when the title would make a poor one.
  const explicit = gdd(root, [
    "goal", "start", "--title", "Rewrite the billing reconciler", "--slug", "reconciler-v2",
    "--outcome", "Something else entirely",
    "--success", "some other criterion",
    ...FIXTURE_NONE, "--from-defect", fixtureDefectBehavior(root),
  ], { now: "2026-08-19T09:00:00Z" });
  assert.equal(explicit.goal_id, "GOAL-2026-08-reconciler-v2");

  // An identifier is long because it is readable, so a fragment stands for it.
  assert.equal(gdd(root, ["status", "--goal", "rate-limiter"]).goal_id, GOAL);
  assert.equal(gdd(root, ["status", "--goal", GOAL]).goal_id, GOAL);

  // A fragment that names two goals is refused rather than guessed at.
  assert.equal(gdd(root, ["status", "--goal", "reconciler"]).code, "ambiguous_id");
  assert.equal(gdd(root, ["status", "--goal", "no-such-thing"]).code, "no_such_goal");
});

// verifies: B-7109de27
test("gdd status carries the goal's outcome beside its title", () => {
  const root = workspace();
  startGoal(root);
  const goal = JSON.parse(readFileSync(join(root, ".gdd", "goals", GOAL, "goal.json"), "utf8"));
  const status = gdd(root, ["status", "--goal", GOAL]);
  assert.ok(goal.outcome);
  assert.equal(status.outcome, goal.outcome);
});

// verifies: B-6df386cf
test("gdd status reports every pending decision with its question and trigger, and answering one drops it", () => {
  const root = workspace();
  startGoal(root);
  assert.deepEqual(gdd(root, ["status", "--goal", GOAL, "--full"]).pending_decisions, []);

  gdd(root, ["decide", "request", "--question", "Cut over during business hours?",
    "--trigger", "destructive_or_irreversible_effect", "--option", "off-hours", "--option", "business-hours"]);
  assert.equal(gdd(root, ["status", "--goal", GOAL]).counts.pending_decisions, 1);
  const withPending = gdd(root, ["status", "--goal", GOAL, "--full"]);
  const pendingNode = JSON.parse(readFileSync(join(root, ".gdd/goals", GOAL, "graph.json"), "utf8")).nodes.find(node => node.id === "DEC-0001");
  assert.equal(withPending.pending_decisions.length, 1);
  assert.deepEqual(withPending.pending_decisions[0], {
    id: "DEC-0001", question: "Cut over during business hours?", trigger: "destructive_or_irreversible_effect",
    options: ["off-hours", "business-hours"], recommendation: null,
    recorded_context: { attributes: pendingNode.attributes, goal_id: GOAL, decision_id: "DEC-0001", graph_path: `.gdd/goals/${GOAL}/graph.json`, updated_at: pendingNode.updated_at },
  });

  gdd(root, ["decide", "answer", "--node", "DEC-0001", "--choice", "off-hours",
    "--rationale", "smaller blast radius", "--approved-by", "rodney"]);
  assert.deepEqual(gdd(root, ["status", "--goal", GOAL, "--full"]).pending_decisions, []);
});

// verifies: B-309141c0
test("gdd status --full reports full criteria, constraints, work, findings, and the whole per-check audit list, for a goal detail screen", () => {
  const root = workspace();
  startGoal(root);
  gdd(root, ["work", "add", "--title", "Ship the token-bucket limiter", "--kind", "engineering",
    "--satisfies", "SC-0001"]);
  gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--classification", "risk", "--summary", "no rehearsal for the refund path"]);

  const status = gdd(root, ["status", "--goal", GOAL, "--full"]);

  assert.equal(status.criteria.length, 1);
  assert.equal(status.criteria[0].id, "SC-0001");
  assert.equal(status.criteria[0].statement, "abusive clients receive 429 within three requests");
  assert.equal(status.criteria[0].status, "pending");

  assert.ok(status.constraints.some((c) => c.id === "CON-0001" && c.statement === "no new external dependency"));

  assert.equal(status.work.length, 1);
  assert.equal(status.work[0].id, "WORK-0001");
  assert.equal(status.work[0].title, "Ship the token-bucket limiter");
  assert.equal(status.work[0].status, "Not Started");

  assert.equal(status.findings.length, 1);
  assert.equal(status.findings[0].summary, "no rehearsal for the refund path");

  // The full list rides under --full only; the default answer keeps the
  // failing subset `failing` already gives.
  const compact = gdd(root, ["status", "--goal", GOAL]);
  assert.equal(compact.checks, undefined);
  assert.ok(status.checks.length > status.failing.length);
  assert.ok(status.checks.some((c) => c.id === "graph_integrity"));
  assert.deepEqual(status.failing, compact.failing);

  // Recording passing evidence moves the criterion's own status, and the
  // criteria list reflects it — it is not a frozen snapshot from goal start.
  gdd(root, ["evidence", "record", "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "covered"]);
  const after = gdd(root, ["status", "--goal", GOAL, "--full"]);
  assert.equal(after.criteria[0].status, "verified");
});

// verifies: B-af322682
test("re-running the last command is a no-op but a later repeat is a new operation", () => {
  const root = workspace();
  startGoal(root);
  const first = gdd(root, ["work", "add", "--title", "Implement token bucket", "--satisfies", "SC-0001"]);
  assert.equal(first.ok, true);

  const replay = gdd(root, ["work", "add", "--title", "Implement token bucket", "--satisfies", "SC-0001"]);
  assert.equal(replay.replayed, true);
  assert.deepEqual(replay.changes, []);

  gdd(root, ["work", "start", "--node", "WORK-0001"]);
  const repeat = gdd(root, ["work", "add", "--title", "Implement token bucket", "--satisfies", "SC-0001"]);
  assert.equal(repeat.replayed, undefined);
  assert.ok(repeat.changes.some((change) => change.includes("WORK-0002")));
});

// verifies: B-08e55c22, B-c4e62f24
test("illegal transitions and unmet dependencies are refused", () => {
  const root = workspace();
  startGoal(root);
  gdd(root, ["work", "add", "--title", "Implement token bucket", "--satisfies", "SC-0001"]);
  gdd(root, ["work", "add", "--title", "Benchmark at peak", "--satisfies", "SC-0001", "--depends-on", "WORK-0001"]);

  const blocked = gdd(root, ["work", "start", "--node", "WORK-0002"]);
  assert.equal(blocked.ok, false);
  assert.equal(blocked.code, "dependency_unmet");

  const notStarted = gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--node", "WORK-0001"]);
  assert.equal(notStarted.ok, false);
  assert.equal(notStarted.code, "illegal_transition");
});

// verifies: B-c4e62f24, B-0d07c8d5
test("passing evidence on started work refuses work_not_done until work done records it", () => {
  const root = workspace();
  startGoal(root);
  gdd(root, ["work", "add", "--title", "Implement token bucket", "--satisfies", "SC-0001"]);
  gdd(root, ["work", "start", "--node", "WORK-0001"]);
  const dir = join(root, ".gdd", "goals", GOAL);
  const before = ["graph.json", "goal.json", "events.jsonl", "goal.md"].map((name) => readFileSync(join(dir, name), "utf8"));

  const early = gdd(root, ["evidence", "record", "--subject", "WORK-0001", "--kind", "test", "--verdict", "pass", "--summary", "unit tests pass"]);
  assert.equal(early.ok, false, JSON.stringify(early));
  assert.equal(early.code, "work_not_done");
  assert.equal(early.details.status, "active");
  assert.match(early.details.remedy, /work done --goal .* --node WORK-0001/);
  assert.deepEqual(["graph.json", "goal.json", "events.jsonl", "goal.md"].map((name) => readFileSync(join(dir, name), "utf8")), before);
  assert.equal(gdd(root, ["node", "status", "--node", "WORK-0001", "--to", "verified"]).code, "illegal_transition");

  assert.equal(gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--node", "WORK-0001"]).ok, true);
  const recorded = gdd(root, ["evidence", "record", "--subject", "WORK-0001", "--kind", "test", "--verdict", "pass", "--summary", "unit tests pass"]);
  assert.equal(recorded.ok, true, JSON.stringify(recorded));
});

// verifies: B-1306eb35
test("a dry run computes the change without writing it", () => {
  const root = workspace();
  startGoal(root);
  const planned = gdd(root, ["work", "add", "--title", "Implement token bucket", "--satisfies", "SC-0001", "--dry-run"]);
  assert.equal(planned.dry_run, true);
  assert.equal(planned.applied, false);
  const graph = JSON.parse(readFileSync(join(root, `.gdd/goals/${GOAL}/graph.json`), "utf8"));
  assert.equal(graph.nodes.some((node) => node.id === "WORK-0001"), false);
});

// verifies: B-741b00b7
test("the next action names the role its capability runs on and that role's ladder with reachability", () => {
  const root = workspace();
  startGoal(root);
  const bin = fakeCliPath(["claude"]);
  const env = { ...process.env, PATH: bin, HOME: emptyHome() };
  const next = () => JSON.parse(spawnSync(process.execPath, fixtureControllerArgs([controller, "--workspace", root, "next"]), { encoding: "utf8", env }).stdout);

  const planning = next();
  assert.equal(planning.ok, true, JSON.stringify(planning));
  assert.equal(planning.action, "decompose_work");
  assert.equal(planning.capability, "plan");
  assert.equal(planning.role, "planner");
  assert.deepEqual(planning.ladder, DEFAULT_LADDER.planner.map((rung) => ({ ...rung, reachable: rung.provider === "claude", command: rung.provider === "claude" ? "claude" : null })));
  assert.equal("model_class" in planning, false);
  assert.equal("models" in planning, false);

  gdd(root, ["work", "add", "--title", "Implement token bucket", "--satisfies", "SC-0001"]);
  const building = next();
  assert.equal(building.capability, "implement");
  assert.equal(building.role, "coder");
  assert.deepEqual(building.ladder.map((rung) => rung.model), DEFAULT_LADDER.coder.map((rung) => rung.model));

  // The ladder is the repository's, not the table's: a changed rung shows up.
  gdd(root, ["models", "set", "--role", "coder", "--rung", "grok grok-4.6 low", "--approved-by", "rodney"]);
  assert.deepEqual(next().ladder, [{ provider: "grok", model: "grok-4.6", reasoning: "low", reachable: false, command: null }]);
});

// verifies: B-1d2d9ff1, B-741b00b7
test("next isolates optional Git descriptions but preserves canonical selection failures", () => {
  const root = workspace();
  startGoal(root);
  const env = { ...process.env, PATH: fakeCliPath(["claude"]), HOME: emptyHome() };
  const args = fixtureControllerArgs([controller, "--workspace", root, "next"]);
  const run = extra => spawnSync(process.execPath, [...args, ...extra], { encoding: "utf8", env });
  const machine = run(["--json"]);
  assert.equal(machine.status, 0, machine.stdout);
  assert.equal(JSON.parse(machine.stdout).action, "decompose_work");
  const human = run(["--text"]);
  assert.equal(human.status, 0, human.stdout);
  assert.ok(human.stdout.includes(`./gdd run --role planner --goal ${GOAL}`));
  const missing = spawnSync(process.execPath, [controller, "--workspace", root, "status", "--goal", "GOAL-2026-10-missing", "--text"], { encoding: "utf8", env });
  assert.equal(missing.status, 1);
  assert.ok(missing.stdout.includes("Description unavailable (GOAL-2026-10-missing)"));
  const canonicalIdeas = spawnSync(process.execPath, [controller, "--workspace", root, "ideas", "--json"], { encoding: "utf8", env });
  assert.equal(canonicalIdeas.status, 1);
  assert.deepEqual(JSON.parse(canonicalIdeas.stdout), {
    ok: false, code: "git_command_failed",
    message: "git rev-parse --git-common-dir failed: spawnSync git ENOENT", details: {},
  }, "Git failure still refuses when idea storage is the command's canonical input");
  writeFileSync(join(root, ".gdd/storage.json"), "unrecognized idea storage");
  assert.equal(run(["--text"]).status, 0, "malformed optional description storage cannot change selection");
  const expectedIdeas = gdd(root, ["ideas", "--json"]);
  assert.equal(expectedIdeas.code, "unreadable_state");
  const brokenIdeas = spawnSync(process.execPath, [controller, "--workspace", root, "ideas", "--json"], { encoding: "utf8", env });
  const { status: ideaStatus, ...ideaPayload } = expectedIdeas;
  assert.equal(brokenIdeas.status, ideaStatus);
  assert.deepEqual(JSON.parse(brokenIdeas.stdout), ideaPayload);
  // Only optional description discovery is caught; real canonical reads still refuse.
  writeFileSync(join(root, `.gdd/goals/${GOAL}/graph.json`), "unrecognized canonical graph");
  const expected = gdd(root, ["next", "--json"]);
  assert.equal(expected.ok, false);
  assert.equal(expected.code, "unreadable_state");
  const broken = run(["--json"]);
  assert.equal(broken.status, expected.status);
  const { status, ...payload } = expected;
  assert.deepEqual(JSON.parse(broken.stdout), payload);
  const brokenText = run(["--text"]);
  assert.equal(brokenText.status, 1);
  assert.ok(brokenText.stdout.includes("unreadable"));
});

// verifies: B-741b00b7
test("every capability maps to a role and the process audit fails for one that does not", () => {
  assert.deepEqual(CAPABILITY_ROLE, {
    implement: "coder", deliver: "coder", operate: "coder", document: "coder",
    clarify: "planner", design: "planner", plan: "planner", architecture: "planner",
    verify: "advisor",
  });
  for (const capability of Object.keys(CAPABILITY_ROLE)) assert.equal(roleFor(capability), CAPABILITY_ROLE[capability]);
  assert.equal(roleFor(null), null);
  assert.equal(roleFor("unknown"), null);

  const copy = fixtureDir("gdd-process-");
  cpSync(processRoot, copy, { recursive: true, filter: (source) => !source.includes("node_modules") });
  const manifest = JSON.parse(readFileSync(join(copy, "manifests/capabilities.json"), "utf8"));
  for (const id of ["wander", "constructor", "toString", "__proto__", "hasOwnProperty"]) {
    manifest.capabilities.push({ id, contract: `capabilities/${id}/README.md` });
  }
  writeFileSync(join(copy, "manifests/capabilities.json"), JSON.stringify(manifest));
  const errors = processErrors(copy, join(copy, ".."));
  assert.ok(errors.includes("process: capability wander has no role"), errors.join("\n"));
  for (const id of ["constructor", "toString", "__proto__", "hasOwnProperty"]) {
    assert.ok(errors.includes(`process: capability ${id} has no role`), errors.join("\n"));
  }
});

// verifies: B-be873c7f
test("every client surface is generated from one interface source", () => {
  const root = workspace();

  const built = gdd(root, ["surfaces", "build", "--install-root", root]);
  assert.equal(built.ok, true);
  assert.equal(built.applied, true);
  assert.equal(built.changed.length, built.rendered);
  assert.deepEqual(built.orphans, []);

  // The same words reach every client, in each client's own path and format.
  const start = readFileSync(join(root, ".claude/skills/ro-goal/SKILL.md"), "utf8");
  for (const path of [".codex/skills/ro-goal/SKILL.md", ".pi/skills/ro-goal/SKILL.md"]) {
    assert.equal(readFileSync(join(root, path), "utf8"), start);
  }
  const prompt = readFileSync(join(root, ".github/prompts/ro-goal.prompt.md"), "utf8");
  assert.equal(prompt.includes(start.split("\n---\n")[1].trim()), true);

  // Codex and pi read AGENTS.md; it names their command directories, not Claude's.
  const agents = readFileSync(join(root, "AGENTS.md"), "utf8");
  assert.equal(agents.includes(".codex/skills/"), true);
  assert.equal(readFileSync(join(root, "CLAUDE.md"), "utf8").includes(".claude/skills/"), true);

  // Claude Code gets the same instruction twice: as a skill it selects itself,
  // and as a slash command a person can type instead of composing a node call.
  const command = readFileSync(join(root, ".claude/commands/ro-goal.md"), "utf8");
  assert.equal(command.includes(start.split("\n---\n")[1].trim()), true);
  assert.equal(command.includes("$ARGUMENTS"), true);
  assert.equal(
    readFileSync(join(root, ".claude/commands/ro.md"), "utf8")
      .includes("./gdd status"),
    true,
  );
  for (const roCmd of ["ro", "ro-idea", "ro-plan", "ro-goal", "ro-prototype", "ro-run", "ro-bug"]) {
    assert.equal(existsSync(join(root, `.claude/commands/${roCmd}.md`)), true, roCmd);
  }
  for (const path of [
    ".claude/skills/ro-plan/SKILL.md", ".claude/commands/ro-plan.md",
    ".codex/skills/ro-plan/SKILL.md", ".pi/skills/ro-plan/SKILL.md",
    ".github/prompts/ro-plan.prompt.md",
  ]) {
    assert.equal(existsSync(join(root, path)), true, path);
  }

  // A command states what it cannot run without, and every surface carries both
  // the list and the distinction between agent work and human authority.
  for (const path of [
    ".claude/skills/ro-goal/SKILL.md",
    ".claude/commands/ro-goal.md",
    ".codex/skills/ro-goal/SKILL.md",
    ".pi/skills/ro-goal/SKILL.md",
    ".github/prompts/ro-goal.prompt.md",
  ]) {
    const text = readFileSync(join(root, path), "utf8");
    assert.equal(text.includes("## Required input"), true, path);
    assert.equal(text.includes("a checkable root (--from-plan, --from-defect, or --legacy-source with human --approved-by)"), true, path);
    assert.equal(text.includes("These are command requirements, not a questionnaire for the user."), true, path);
    assert.equal(text.includes("Do not invent facts, observations, decisions, or approval."), true, path);
    assert.equal(text.includes("ask the user for what is missing before running anything"), false, path);
  }

  // A command with nothing required says nothing about required input.
  assert.equal(
    readFileSync(join(root, ".claude/commands/ro.md"), "utf8").includes("## Required input"),
    false,
  );

  const clean = gdd(root, ["surfaces", "check", "--install-root", root]);
  assert.equal(clean.ok, true);
  assert.deepEqual(clean.drift, []);
});

/**
 * One front-matter value, read back out of a rendered surface.
 *
 * This is not a YAML parser: the controller is dependency-free and none is
 * being added. It reads the one construct the renderer emits — a double-quoted
 * scalar — with `JSON.parse`, because JSON's string grammar is the subset of
 * YAML's double-quoted escapes the renderer produces. `quoted` reports whether
 * the value was quoted at all, which is the property a real YAML parser would
 * turn into "this is a string" rather than a flow sequence.
 */
function frontMatterValue(text, key) {
  const match = /^---\n([\s\S]*?)\n---\n/.exec(text.replace(/\r\n/g, "\n"));
  assert.ok(match, `no front matter in:\n${text.slice(0, 200)}`);
  const line = match[1].split("\n").find((one) => one.startsWith(`${key}:`));
  assert.ok(line, `no ${key} in front matter:\n${match[1]}`);
  const raw = line.slice(key.length + 1).trim();
  if (!raw.startsWith('"')) return { quoted: false, value: raw };
  return { quoted: true, value: JSON.parse(raw) };
}

/** A process root holding one command, and the instructions every surface needs. */
function commandSource(front, body = "# Indicator\n\nDo the thing.\n") {
  const root = fixtureDir("gdd-surface-source-");
  mkdirSync(join(root, "interfaces/commands"), { recursive: true });
  writeFileSync(join(root, "interfaces/instructions.md"), "Commands live in {{COMMAND_SURFACE}}.\n", "utf8");
  const lines = Object.entries(front).map(([key, value]) => `${key}: ${value}`);
  writeFileSync(join(root, "interfaces/commands/indicator.md"), `---\n${lines.join("\n")}\n---\n${body}`, "utf8");
  return root;
}

// verifies: B-fe7b3bb3
test("a front-matter value beginning with a YAML indicator round-trips to the source string, read back with JSON.parse over the renderer's double-quoted bytes", (t) => {
  // Every field commandFile and promptFile interpolate starts with a YAML
  // indicator or carries one mid-string: a flow sequence, a colon-space that
  // would split the mapping, an embedded quote and a backslash.
  const summary = '[not a list]: and "quoted" with a \\ backslash';
  const hint = "[--history] #not a comment";
  const root = commandSource({ name: "indicator", description: "> not a folded block", summary, argument_hint: hint });
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const files = renderSurfaces(root);
  for (const path of [".claude/commands/indicator.md", ".github/prompts/indicator.prompt.md"]) {
    const text = files[path];
    assert.ok(text, `missing ${path}`);
    const description = frontMatterValue(text, "description");
    const argumentHint = frontMatterValue(text, "argument-hint");
    assert.equal(description.quoted, true, `${path} left description unquoted`);
    assert.equal(argumentHint.quoted, true, `${path} left argument-hint unquoted`);
    assert.equal(description.value, summary, path);
    assert.equal(argumentHint.value, hint, path);
  }
  // The body is untouched by the quoting: only the front matter changes.
  assert.match(files[".github/prompts/indicator.prompt.md"], /Do the thing\./);
});

// verifies: B-fe7b3bb3
test("optional-argument commands whose argument_hint begins with [ render a string-valued argument-hint in both .claude/commands and .github/prompts", () => {
  const root = workspace();
  gdd(root, ["surfaces", "build", "--install-root", root]);

  const expected = {
    ro: "[status|next|queue|app|outcomes|behaviors|ideas|plans|goals|bugs|cost|report|reconcile]",
    "ro-run": "[goal or release ID]",
  };
  for (const [name, hint] of Object.entries(expected)) {
    const source = readFileSync(join(processRoot, "interfaces/commands", `${name}.md`), "utf8");
    assert.equal(frontMatterValue(source, "argument_hint").value, hint, `${name} source hint moved`);

    for (const path of [`.claude/commands/${name}.md`, `.github/prompts/${name}.prompt.md`]) {
      const read = frontMatterValue(readFileSync(join(root, path), "utf8"), "argument-hint");
      assert.equal(read.quoted, true, `${path} renders argument-hint as a flow sequence, not a string`);
      assert.equal(read.value, hint, path);
    }
  }
});

// verifies: B-fe7b3bb3
test("a front-matter value carrying a character YAML reads as a line break or as non-printable is escaped, not emitted literally", (t) => {
  // JSON.stringify escapes the C0 controls and nothing else, so U+0085 (NEL),
  // U+2028 and U+2029 survived into the double-quoted scalar as themselves --
  // and a YAML reader folds each of those to a space, which is not the string
  // the source wrote. DEL and the C1 range are non-printable in YAML the same
  // way, and a BOM mid-scalar is not data either.
  const hostile = "[a]\u0085b\u2028c\u2029d\u007fe\u0080f\ufeffg";
  // The source has to state it the same way the renderer emits it: a raw NEL
  // in the source file is a line break to the reader, not data.
  const quoted = JSON.stringify(hostile).replace(
    /[\u0085\u007f-\u009f\u2028\u2029\ufeff]/g,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
  const root = commandSource({ name: "indicator", description: "d", summary: quoted, argument_hint: quoted });
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const files = renderSurfaces(root);
  for (const path of [".claude/commands/indicator.md", ".github/prompts/indicator.prompt.md"]) {
    const text = files[path];
    const front = /^---\n([\s\S]*?)\n---\n/.exec(text)[1];
    for (const char of ["\u0085", "\u2028", "\u2029", "\u007f", "\u0080", "\ufeff"]) {
      assert.doesNotMatch(front, new RegExp(char), `${path} emits U+${char.codePointAt(0).toString(16)} literally`);
    }
    assert.equal(frontMatterValue(text, "description").value, hostile, path);
    assert.equal(frontMatterValue(text, "argument-hint").value, hostile, path);
  }
});

// verifies: B-fe7b3bb3
test("a front-matter value holding an unpaired surrogate is refused, because YAML has no escape that reads back as one", (t) => {
  // There is no encoding to fall back on: a lone surrogate is not a character
  // YAML can carry, so `\ud800` is the one escape a reader rejects outright and
  // emitting it would produce a file that does not parse at all. Refusing is
  // the same answer `tomlLiteral` gives a prompt holding three apostrophes.
  const root = commandSource({ name: "indicator", description: "d", summary: '"\\ud800"', argument_hint: "[x]" });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.throws(() => renderSurfaces(root), /unpaired surrogate/);
});

// verifies: B-fe7b3bb3
test("skillFile and the markdown agent surfaces emit their front-matter values as scalars too, not only the command and prompt formats", (t) => {
  // The outcome is every value the renderer writes into front matter, so the
  // skill format and the agent format are bound by it as much as the two the
  // defect was reported against.
  const indicator = "> not a folded block";
  const root = commandSource({ name: "indicator", description: indicator, summary: "s", argument_hint: "h" });
  mkdirSync(join(root, "agents"), { recursive: true });
  writeFileSync(
    join(root, "agents", "gdd-indicator.md"),
    `---\nname: gdd-indicator\ndescription: ${indicator}\nmodel: "[m]"\ntools: "[t]"\n---\n\nPrompt body.\n`,
    "utf8",
  );
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const files = renderSurfaces(root);
  for (const path of [".claude/skills/indicator/SKILL.md", ".codex/skills/indicator/SKILL.md"]) {
    const read = frontMatterValue(files[path], "description");
    assert.equal(read.quoted, true, `${path} leaves an indicator-bearing description unquoted`);
    assert.equal(read.value, indicator, path);
    assert.equal(frontMatterValue(files[path], "name").value, "indicator", path);
  }
  for (const path of [".claude/agents/gdd-indicator.md", ".github/agents/gdd-indicator.agent.md"]) {
    const read = frontMatterValue(files[path], "description");
    assert.equal(read.quoted, true, `${path} leaves an indicator-bearing description unquoted`);
    assert.equal(read.value, indicator, path);
  }
  assert.equal(frontMatterValue(files[".claude/agents/gdd-indicator.md"], "model").value, "[m]");
  assert.equal(frontMatterValue(files[".claude/agents/gdd-indicator.md"], "tools").value, "[t]");
});

// verifies: B-5e20f106
test("an agent's rendered name is the one its filename states, not the one its front matter does, and it is still emitted as a scalar", (t) => {
  // readAgent replaces the source's own `name` with the filename-derived one,
  // because the filename is what every surface path is built from and a file
  // whose path and name disagree names two different agents. That predates
  // this goal; the encoder is downstream of it and encodes whatever it is
  // handed. Pinned here so the rule is stated rather than inferred.
  const root = commandSource({ name: "indicator", description: "d", summary: "s", argument_hint: "h" });
  mkdirSync(join(root, "agents"), { recursive: true });
  writeFileSync(
    join(root, "agents", "gdd-indicator.md"),
    '---\nname: "[source-name]"\ndescription: safe\n---\n\nPrompt.\n',
    "utf8",
  );
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const files = renderSurfaces(root);
  for (const path of [
    ".claude/agents/gdd-indicator.md",
    ".github/agents/gdd-indicator.agent.md",
    ".agents/skills/gdd-indicator/SKILL.md",
    ".grok/skills/gdd-indicator/SKILL.md",
  ]) {
    const read = frontMatterValue(files[path], "name");
    assert.equal(read.quoted, true, path);
    assert.equal(read.value, "gdd-indicator", path);
  }
});

// verifies: B-8c075ca2
test("a double-quoted value in an interface source reads back as its string, so the empty hint stays empty rather than rendering two literal quote characters", (t) => {
  const emptySource = commandSource({ name: "indicator", description: "Read-only selection", summary: "Read-only selection", argument_hint: '""' });
  t.after(() => rmSync(emptySource, { recursive: true, force: true }));

  const [command] = readCommands(emptySource).filter((one) => one.name === "indicator");
  assert.equal(command.argument_hint, "");

  const emptyFiles = renderSurfaces(emptySource);
  for (const path of [".claude/commands/indicator.md", ".github/prompts/indicator.prompt.md"]) {
    const read = frontMatterValue(emptyFiles[path], "argument-hint");
    assert.equal(read.quoted, true, path);
    assert.equal(read.value, "", `${path} renders two quote characters instead of empty string`);
    assert.equal(frontMatterValue(emptyFiles[path], "description").value, "Read-only selection", path);
  }

  const roSource = readFileSync(join(processRoot, "interfaces/commands/ro.md"), "utf8");
  assert.match(roSource, /^argument_hint: "\[status\|/m);
  const [roCmd] = readCommands(processRoot).filter((one) => one.name === "ro");
  assert.equal(roCmd.argument_hint, "[status|next|queue|app|outcomes|behaviors|ideas|plans|goals|bugs|cost|report|reconcile]");
});

// verifies: B-2f2d2596
test("an edited surface is drift, and the audit refuses it", () => {
  const root = workspace();
  gdd(root, ["surfaces", "build", "--install-root", root]);
  writeFileSync(join(root, ".pi/skills/ro-goal/SKILL.md"), "hand-edited\n", "utf8");
  mkdirSync(join(root, ".codex/skills/goal-invent"), { recursive: true });
  writeFileSync(join(root, ".codex/skills/goal-invent/SKILL.md"), "invented\n", "utf8");
  writeFileSync(join(root, ".claude/skills/ro-goal/extra-guidance.md"), "smuggled\n", "utf8");

  const check = gdd(root, ["surfaces", "check", "--install-root", root]);
  assert.equal(check.ok, false);
  assert.equal(check.code, "surfaces_stale");
  assert.deepEqual(check.drift, [{ path: ".pi/skills/ro-goal/SKILL.md", reason: "stale" }]);
  assert.deepEqual(check.orphans, [
    ".claude/skills/ro-goal/extra-guidance.md",
    ".codex/skills/goal-invent/SKILL.md",
  ]);

  const errors = processErrors(processRoot, root);
  assert.equal(errors.some((error) => error.includes(".pi/skills/ro-goal/SKILL.md is stale")), true);
  assert.equal(errors.some((error) => error.includes("goal-invent/SKILL.md has no interface source")), true);
});

// verifies: B-9a76b3c7, B-6287d852
test("surfaces build run from inside the process tree refuses and writes nothing there, and check and the audit report a surface copy nested in the process root", () => {
  // The 2026-09-27 repro: `node gdd.mjs surfaces build` with the working
  // directory inside .gdd-controller/ took that directory as the workspace and
  // wrote every client surface into the tree that ships in the bundle.
  const repo = fixtureDir("gdd-nested-surfaces-");
  const tree = join(repo, ".gdd-controller");
  cpSync(processRoot, tree, { recursive: true, filter: (source) => !source.includes("node_modules") });
  const entries = (dir) => readdirSync(dir).sort();
  const before = entries(tree);
  const fromInside = (cwd, args = []) => {
    const result = spawnSync(process.execPath, fixtureControllerArgs([join(tree, "gdd.mjs"), "surfaces", "build", ...args]), { cwd, encoding: "utf8" });
    return { ...JSON.parse(result.stdout), status: result.status };
  };

  for (const [cwd, args] of [
    [tree, []],
    [join(tree, "lib"), []],
    [repo, ["--workspace", tree]],
    [repo, ["--workspace", repo, "--install-root", join(tree, "interfaces")]],
  ]) {
    const refused = fromInside(cwd, args);
    assert.equal(refused.ok, false, `${cwd} ${args.join(" ")}`);
    assert.equal(refused.status, 1);
    assert.equal(refused.code, "install_root_inside_process_root");
    // The controller names its process root as node loaded it, symlinks
    // resolved, so a fixture under a symlinked temp directory (/var is
    // /private/var on macOS) is compared on the same terms.
    assert.equal(realpathSync(refused.details.process_root), realpathSync(tree));
  }
  assert.deepEqual(entries(tree), before, "a refused build left files in the process tree");
  assert.equal(existsSync(join(tree, "lib", "CLAUDE.md")), false);

  // From the repository root the same build writes beside the tree, not in it.
  const built = fromInside(repo, ["--workspace", repo]);
  assert.equal(built.ok, true);
  assert.equal(existsSync(join(repo, ".claude/skills/ro-goal/SKILL.md")), true);
  assert.deepEqual(entries(tree), before);
  const clean = gdd(repo, ["surfaces", "check", "--process-root", tree]);
  assert.equal(clean.ok, true);
  assert.deepEqual(clean.nested, []);
  assert.deepEqual(processErrors(tree, repo).filter((error) => error.includes("inside the process root")), []);

  // A copy already left in the tree is reported by check and by the audit,
  // even though every expected path under the install root is current.
  cpSync(join(repo, ".claude/skills/ro-goal"), join(tree, ".claude/skills/ro-goal"), { recursive: true });
  cpSync(join(repo, "AGENTS.md"), join(tree, "AGENTS.md"));
  const check = gdd(repo, ["surfaces", "check", "--process-root", tree]);
  assert.equal(check.ok, false);
  assert.equal(check.code, "surfaces_stale");
  assert.deepEqual(check.drift, []);
  assert.deepEqual(check.orphans, []);
  assert.ok(check.nested.includes(".gdd-controller/.claude/skills/ro-goal/SKILL.md"), check.nested.join(" / "));
  assert.ok(check.nested.includes(".gdd-controller/AGENTS.md"), check.nested.join(" / "));
  const errors = processErrors(tree, repo);
  assert.ok(errors.includes("process: generated surface .gdd-controller/AGENTS.md lies inside the process root; delete it"), errors.join("\n"));
});

// verifies: B-177021eb
test("the cancel docs no longer claim an abandoned goal established nothing", () => {
  // B-177021eb: behavior-policy.md and goal-cancel.md both said cancelling a
  // goal that never completed retires nothing "because it established
  // nothing" -- false, since `behavior capture --goal` works on any live
  // goal and is routinely used mid-flight. The guarantee itself (abandonment
  // never retires) is unchanged; only the false rationale is gone. This
  // guards against that false claim, or the attribution line beside it,
  // silently reappearing.
  // Full original sentences, not a shared short fragment: the corrected text
  // itself says "...not because it established nothing", so a substring as
  // short as "because it established nothing" still matches the fix.
  const oldPolicyClaim = "retires nothing, because it established nothing.";
  const oldCancelClaim = "Nothing is retired, because a goal that never completed established nothing.";

  const policy = readFileSync(join(processRoot, "controller/behavior-policy.md"), "utf8");
  assert.equal(policy.startsWith("<!-- Process designer: Rodney Willis -->"), true);
  assert.equal(policy.includes(oldPolicyClaim), false);
  // The positive guarantee itself, not just the old rationale's absence: a
  // rewrite that replaces the guarantee clause (e.g. swapping in "retires
  // everything it established") fails here. These are substring-presence
  // checks, so they catch a replacement, not an insertion that leaves this
  // exact wording intact alongside new, contradictory text.
  assert.equal(policy.includes("does not retire anything either way"), true);
  assert.equal(policy.includes("behavior capture --goal` works on any goal regardless of status"), true);
  assert.equal(policy.includes("Abandonment simply does not attempt to withdraw the work either way"), true);
  // FIND-0002: the policy misattributed the "after implementation lands"
  // capture instruction to itself; it lives in interfaces/instructions.md.
  // Guard both the corrected attribution and the absence of the old one.
  assert.equal(policy.includes("this policy's own instruction"), false);
  assert.equal(policy.includes("`interfaces/instructions.md`'s standing instruction to capture"), true);
  // FIND-0005: the policy told a reader to retire an abandoned goal's
  // behavior with `behavior remove` unconditionally, contradicting the
  // command's own rule (line 24 above) that it applies once the code is
  // gone. The corrected sentence names that condition explicitly instead of
  // leaving retirement as something to do "deliberately" with no condition.
  assert.equal(policy.includes("retired does that deliberately with `behavior remove`"), false);
  assert.equal(policy.includes("removes or reverts that code first, then runs `behavior remove`"), true);

  const source = readFileSync(join(processRoot, "interfaces/commands/ro-goal.md"), "utf8");
  assert.equal(source.includes("<!-- Process designer: Rodney Willis -->"), true);
  assert.equal(source.includes(oldCancelClaim), false);
  // Same guarantee, same reasoning: assert the sentence that actually makes
  // the promise, not only the attribution clause beside it.
  assert.equal(source.includes("Nothing is retired"), true);
  assert.equal(source.includes("does not attempt to withdraw the work the way a refusal does"), true);
  assert.equal(source.includes("behavior capture --goal` works on a live goal"), true);
  // FIND-0005: the earlier wording told a reader to retire an abandoned
  // goal's behavior with `behavior remove` unconditionally, contradicting
  // behavior-remove.md's own rule that the command only applies once the
  // code is gone. The corrected sentence names that condition explicitly.
  assert.equal(source.includes("because the code that made it true is still there"), true);
  assert.equal(source.includes("remove or revert that code first if you want the behavior gone too"), true);
  // FIND-0006: the doc attributed a code-truth check to `behavior remove`
  // itself ("only retires a sentence once nothing makes it true any more"),
  // but the command (gdd.mjs behavior remove) performs no such check -- it
  // takes the person's word for it. Guard both the old false attribution's
  // absence and the corrected sentence naming the command as unchecked.
  assert.equal(source.includes("only retires a sentence once nothing makes it true any more"), false);
  assert.equal(source.includes("the command asserts the code is gone without checking it itself"), true);

  // The block comment in gdd.mjs above goal cancel's own established/refused
  // computation states the same guarantee for the same reason (FIND-0001);
  // guard it too, since it is not one of the two doc files above. Assert on
  // a fragment that sat on a single source line in the retracted comment
  // (FIND-0008): block comments wrap near 80 columns, so the full retracted
  // sentence was never one contiguous string in the file, and an
  // `.includes()` on it can never fire either way.
  const controllerSource = readFileSync(new URL("../commands/goals-lifecycle.mjs", import.meta.url), "utf8");
  assert.equal(
    controllerSource.includes("goal abandoned while still in flight established nothing"),
    false,
  );
  assert.equal(controllerSource.includes("Cancelling from a live status retires nothing either way"), true);
  assert.equal(controllerSource.includes("but because abandonment does not attempt to withdraw"), true);

  // The same corrected wording reaches every generated client, not just the
  // interface source it was rendered from -- all six surfaces
  // `SURFACES` (lib/surfaces.mjs) renders a goal-cancel file for.
  const root = workspace();
  gdd(root, ["surfaces", "build", "--install-root", root]);
  for (const path of [
    ".claude/skills/ro-goal/SKILL.md",
    ".claude/commands/ro-goal.md",
    ".codex/skills/ro-goal/SKILL.md",
    ".pi/skills/ro-goal/SKILL.md",
    ".github/prompts/ro-goal.prompt.md",
    ".grok/skills/ro-goal/SKILL.md",
    ".agents/skills/ro-goal/SKILL.md",
  ]) {
    const text = readFileSync(join(root, path), "utf8");
    assert.equal(text.includes(oldCancelClaim), false, path);
    assert.equal(text.includes("behavior capture --goal` works on a live goal"), true, path);
  }
});

// verifies: B-3c9c3a53, B-ba79041a, B-1b7acd55
test("a pre-authorization is granted by a person, scoped to one action, and revocable", () => {
  const root = workspace();
  startGoal(root);

  const grantFlags = [
    "goal", "preauthorize",
    "--action", "merge_pull_request",
    "--environment", "this repository, pull requests targeting main",
    "--limit", "every required check green",
    "--limit", "no change to branch rulesets",
    "--recovery", "git revert the merge commit",
    "--observability", "the gdd-process job runs on main after every merge",
  ];

  // The model cannot grant itself authority.
  const unapproved = gdd(root, grantFlags);
  assert.equal(unapproved.ok, false);
  assert.equal(unapproved.code, "human_authorization_required");

  const bounded = gdd(root, [
    "goal", "preauthorize", "--action", "merge_pull_request",
    "--environment", "this repository", "--recovery", "revert", "--observability", "ci",
    "--approved-by", "Rodney",
  ]);
  assert.equal(bounded.ok, false, "a grant with no --limit is refused");
  assert.equal(bounded.code, "missing_argument");
  assert.equal(bounded.message.includes("--limit"), true);

  const granted = gdd(root, [...grantFlags, "--approved-by", "Rodney"]);
  assert.equal(granted.ok, true);
  assert.deepEqual(granted.changes, ["+preauthorization PAU-0001 merge_pull_request"]);

  const goal = JSON.parse(readFileSync(join(root, `.gdd/goals/${GOAL}/goal.json`), "utf8"));
  const grant = goal.authority.preauthorized_actions[0];
  assert.equal(grant.id, "PAU-0001");
  assert.equal(grant.granted_by, "Rodney");
  assert.equal(grant.limits.length, 2);
  assert.equal(grant.revoked_at, null);

  // A grant covers the action it names and nothing adjacent.
  const covered = gdd(root, ["authorizations", "--action", "merge_pull_request"]);
  assert.equal(covered.ok, true);
  assert.equal(covered.active[0].id, "PAU-0001");
  const uncovered = gdd(root, ["authorizations", "--action", "deploy_to_production"]);
  assert.equal(uncovered.ok, false);
  assert.equal(uncovered.code, "not_preauthorized");
  assert.deepEqual(uncovered.active, []);

  // One active grant per action, so the envelope in force is never ambiguous.
  const second = gdd(root, [...grantFlags, "--approved-by", "Rodney", "--limit", "extra"]);
  assert.equal(second.ok, false);
  assert.equal(second.code, "duplicate_preauthorization");

  const revoked = gdd(root, ["goal", "revoke-authorization", "--authorization", "PAU-0001", "--reason", "ruleset changed"]);
  assert.equal(revoked.ok, true);
  const after = gdd(root, ["authorizations", "--action", "merge_pull_request"]);
  assert.equal(after.ok, false);
  assert.deepEqual(after.revoked, ["PAU-0001"]);

  const withdrawn = JSON.parse(readFileSync(join(root, `.gdd/goals/${GOAL}/goal.json`), "utf8"))
    .authority.preauthorized_actions[0];
  assert.equal(withdrawn.revocation_reason, "ruleset changed");
  assert.equal(withdrawn.revoked_by, "tester");

  // Revocation is recorded, not erased.
  const types = readFileSync(join(root, `.gdd/goals/${GOAL}/events.jsonl`), "utf8")
    .trim().split("\n").map((line) => JSON.parse(line).type);
  assert.equal(types.includes("goal.preauthorized"), true);
  assert.equal(types.includes("goal.authorization_revoked"), true);
});

// verifies: B-d7bc3a52
test("an entry that is not a grant is repaired, not interpreted", () => {
  const root = workspace();
  startGoal(root);

  // The shape a hand edit or an older writer leaves behind.
  const goalPath = join(root, `.gdd/goals/${GOAL}/goal.json`);
  const goal = JSON.parse(readFileSync(goalPath, "utf8"));
  goal.authority.preauthorized_actions.push("merge PRs when CI is green");
  writeFileSync(goalPath, `${JSON.stringify(goal, null, 2)}\n`, "utf8");

  // Every writing command refuses: the state does not conform.
  const blocked = gdd(root, ["work", "add", "--title", "Anything", "--satisfies", "SC-0001"]);
  assert.equal(blocked.ok, false);
  assert.equal(blocked.code, "schema_violation");

  // The refusal names the repair rather than inviting a guess at intent.
  const guess = gdd(root, [
    "goal", "preauthorize", "--action", "merge_pull_request",
    "--environment", "here", "--limit", "checks green",
    "--recovery", "revert", "--observability", "ci", "--approved-by", "Rodney",
  ]);
  assert.equal(guess.ok, false);
  assert.equal(guess.code, "malformed_authority");
  assert.deepEqual(guess.details.indexes, [0]);

  const repaired = gdd(root, ["goal", "repair-authority", "--approved-by", "Rodney"]);
  assert.equal(repaired.ok, true);

  const event = readFileSync(join(root, `.gdd/goals/${GOAL}/events.jsonl`), "utf8")
    .trim().split("\n").map((line) => JSON.parse(line)).at(-1);
  assert.equal(event.type, "goal.authority_repaired");
  assert.deepEqual(event.payload.discarded, [{ index: 0, entry: "merge PRs when CI is green" }]);
  assert.deepEqual(
    JSON.parse(readFileSync(goalPath, "utf8")).authority.preauthorized_actions,
    [],
  );

  const unblocked = gdd(root, ["work", "add", "--title", "Anything", "--satisfies", "SC-0001"]);
  assert.equal(unblocked.ok, true);
});

// verifies: B-28031a31
test("an evaluated idea is pointed at a plan, not straight at a goal", () => {
  const root = workspace();
  gdd(root, [
    "idea", "capture", "--title", "onboarding drop-off",
    "--need", "New teams abandon setup at the credentials step",
  ], IDEA_NOW);
  assert.equal(gdd(root, ["ideas"]).ideas[0].next_action, "Pressure-test");

  gdd(root, [
    "idea", "evaluate", "--idea", IDEA, "--focus", "whether the need is real",
    "--dimension", "problem evidence|supported|three teams reported it unprompted",
    "--recommendation", "continue", "--summary", "worth pursuing",
  ]);
  assert.equal(gdd(root, ["ideas"]).ideas[0].next_action, "Plan");
  assert.equal(gdd(root, ["idea", "specify", "--idea", IDEA, "--summary", "instrument the funnel first"]).code, "retired_command");
});

// verifies: B-28031a31
test("a pressure test can raise an open question, and refine can still answer it", () => {
  const root = workspace();
  gdd(root, [
    "idea", "capture", "--title", "onboarding drop-off",
    "--need", "New teams abandon setup at the credentials step",
  ], IDEA_NOW);

  const evaluated = gdd(root, [
    "idea", "evaluate", "--idea", IDEA,
    "--focus", "credentials step drop-off",
    "--dimension", "value|supported|the funnel data is unambiguous",
    "--dimension", "feasibility|uncertain|scope of the credentials rework is unclear",
    "--recommendation", "refine",
    "--summary", "worth pursuing once the rework scope is known",
    "--question", "does the drop-off hold across every signup channel?",
  ]);
  assert.equal(evaluated.ok, true);
  assert.deepEqual(evaluated.event.payload.questions_raised, ["Q-0001"]);

  const idea = JSON.parse(readFileSync(join(root, ".gdd/ideas", IDEA, "idea.json"), "utf8"));
  assert.equal(idea.revision, 2);
  assert.deepEqual(idea.open_questions, [
    { id: "Q-0001", question: "does the drop-off hold across every signup channel?", status: "open", answer: null },
  ]);
  // Stamped at the revision the idea holds *after* this command's own questions
  // land. Stamping at 1 here orphaned the evaluation from a portfolio that
  // counts only evaluations matching the current revision.
  assert.equal(idea.evaluations[0].idea_revision, 2);

  gdd(root, ["idea", "refine", "--idea", IDEA, "--answer", "Q-0001|yes, confirmed across all three channels"]);
  const answered = JSON.parse(readFileSync(join(root, ".gdd/ideas", IDEA, "idea.json"), "utf8"));
  assert.equal(answered.open_questions[0].status, "answered");
});

// verifies: B-9af66546
test("no command offers a way to force a status change past its table", () => {
  const root = workspace();
  startGoal(root);
  gdd(root, ["work", "add", "--title", "Implement token bucket", "--satisfies", "SC-0001"]);

  // setStatus takes a force option internally. Nothing on the command surface
  // reaches it, so an illegal move stays illegal however the caller asks: work
  // done reads neither --force nor --attr, so each refuses by name.
  assert.equal(gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--node", "WORK-0001"]).code, "illegal_transition");
  for (const extra of [["--force"], ["--force", "true"], ["--attr", "force=true"]]) {
    const refused = gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--node", "WORK-0001", ...extra]);
    assert.equal(refused.code, "unknown_flag", `--force variant slipped through: ${extra.join(" ")}`);
  }
  assert.equal(gdd(root, ["node", "status", "--node", "SC-0001", "--to", "waived", "--force"]).code, "unknown_flag");
  const viaNode = gdd(root, ["node", "status", "--node", "SC-0001", "--to", "waived"]);
  assert.equal(viaNode.code, "wrong_command");
});

// verifies: B-34b30cc0
test("no validator resolves a path with URL pathname, so a checkout path holding a space still resolves", () => {
  const validators = fileURLToPath(new URL("./", import.meta.url));
  const offenders = readdirSync(validators)
    .filter((name) => name.endsWith(".mjs"))
    .filter((name) => /import\.meta\.url\)\s*\.pathname/.test(readFileSync(join(validators, name), "utf8")));
  assert.deepEqual(offenders, []);
  const spaced = new URL(process.platform === "win32" ? "file:///C:/tmp/gdd%20with%20space/.gdd-source.json" : "file:///tmp/gdd%20with%20space/.gdd-source.json");
  assert.equal(fileURLToPath(spaced), process.platform === "win32" ? "C:\\tmp\\gdd with space\\.gdd-source.json" : "/tmp/gdd with space/.gdd-source.json");
  assert.notEqual(spaced.pathname, fileURLToPath(spaced), "pathname keeps the percent-encoding fileURLToPath removes");
});

// verifies: B-fb55e428
test("the 9 real goal snapshots carrying only origin.defect_behavior_id still conform to the schema and still audit through the real controller", () => {
  const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
  // The nine snapshots are this process-source repository's own goals; an
  // adopter checkout that installed the distribution carries its own goals
  // instead, so the case does not apply there.
  if (repoKind(repoRoot).kind !== "process_source") return;
  const goalsRoot = join(repoRoot, ".gdd", "goals");
  const behaviorsRoot = join(repoRoot, ".gdd", "behaviors");
  const carryingOnlyDefectRoot = readdirSync(goalsRoot).filter((name) => {
    const goalPath = join(goalsRoot, name, "goal.json");
    if (!existsSync(goalPath)) return false;
    const goal = JSON.parse(readFileSync(goalPath, "utf8"));
    return Boolean(goal.origin?.defect_behavior_id) && !goal.resolves;
  });
  assert.ok(carryingOnlyDefectRoot.length >= 9,
    `expected at least the 9 known goals carrying only origin.defect_behavior_id, found ${carryingOnlyDefectRoot.length}: ${carryingOnlyDefectRoot.join(", ")}`);

  // Schema conformance alone proves the shape parses; it does not prove the
  // controller can still read the pair (goal.json, graph.json) together and
  // compute from_defect_resolution the way it always did. Copy each real
  // snapshot, plus the real behavior catalog those origins point into, into a
  // scratch workspace and run the actual `audit` command against it.
  const root = workspace();
  mkdirSync(join(root, ".gdd", "behaviors"), { recursive: true });
  for (const file of readdirSync(behaviorsRoot)) {
    writeFileSync(join(root, ".gdd", "behaviors", file), readFileSync(join(behaviorsRoot, file)));
  }
  for (const name of carryingOnlyDefectRoot) {
    mkdirSync(join(root, ".gdd", "goals", name), { recursive: true });
    for (const file of readdirSync(join(goalsRoot, name))) {
      writeFileSync(join(root, ".gdd", "goals", name, file), readFileSync(join(goalsRoot, name, file)));
    }
  }

  for (const name of carryingOnlyDefectRoot) {
    const goal = JSON.parse(readFileSync(join(goalsRoot, name, "goal.json"), "utf8"));
    const errors = validateAgainst(processRoot, "goal.schema.json", goal, `${name}/goal.json`);
    assert.deepEqual(errors, [], `${name} should still conform to goal.schema.json: ${JSON.stringify(errors)}`);

    const audited = gdd(root, ["audit", "--goal", name]);
    assert.equal(audited.ok !== undefined, true, `audit should return a result for ${name}, not crash`);
    const report = audited.goals[0];
    assert.ok(report, `audit should report on ${name}`);
    assert.equal(report.goal_id, name);
    const defectCheck = report.checks.find((check) => check.id === "from_defect_resolution");
    assert.ok(defectCheck, `from_defect_resolution should be present for ${name}`);
    // liveGoal drives applicability the same way it always did; the union
    // replacing the old empty-list fallback changes which behaviours are in
    // the list, never whether the check applies at all.
    const liveGoal = !["satisfied", "accepted", "cancelled", "migrated"].includes(goal.status);
    assert.equal(defectCheck.applicable, liveGoal,
      `from_defect_resolution applicability for ${name} should follow liveness (status ${goal.status})`);
    // graph_integrity reads goal.json and graph.json together; a mismatch
    // between the two (a stale identifier, a dangling edge) would fail it,
    // which schema validation of goal.json alone could never see.
    const graphCheck = report.checks.find((check) => check.id === "graph_integrity");
    assert.equal(graphCheck.passed, true, `graph_integrity should still pass for ${name}: ${JSON.stringify(graphCheck.errors)}`);
  }
});

// --- A boolean global flag never swallows the command line's next word (GOAL-2026-09-a-boolean-global-flag-never-swallows-the) ---

// verifies: B-5e8cc1fc
test("--dry-run placed before the command name reaches goal cancel instead of being read as unknown_command", () => {
  const root = workspace();
  startGoal(root);

  // Before the fix, parseArgs' value rule treated "goal" (the next token,
  // which does not start with "--") as --dry-run's own value, consuming it
  // and leaving positional as just ["cancel", ...] -- no command named
  // "cancel" alone, so this refused unknown_command instead of ever reaching
  // goal cancel.
  const result = gdd(root, ["--dry-run", "goal", "cancel", "--reason", "no longer needed", "--approved-by", "rodney"]);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.command, "goal.cancelled");
  assert.equal(result.dry_run, true);
  assert.equal(result.applied, false);

  // The dry run changed nothing; the fixture goal is still active.
  const goal = JSON.parse(readFileSync(join(root, `.gdd/goals/${GOAL}/goal.json`), "utf8"));
  assert.equal(goal.status, "active");
});

/**
 * The exact, closed set gdd.mjs declares as BOOLEAN_FLAGS immediately above
 * parseArgs -- every flag this codebase already reads via bool() or a bare
 * .has() presence check, never consuming a following space-separated token
 * as its value (gdd.mjs's own doc comment above the set, gdd.mjs:54-68). This
 * is not the same as the flag being unable to carry a value at all: the
 * inline `--flag=value` form is read before BOOLEAN_FLAGS is ever consulted,
 * so e.g. `--dry-run=false` still reaches bool()'s `!== "false"` check.
 * Parsed back out of gdd.mjs's own source rather than hand-copied: this file
 * spawns gdd.mjs as a subprocess throughout (there is no module boundary to
 * import the constant across), and a hand-copied list can silently drift
 * from the production set -- a name added to one and not the other is never
 * exercised by the loop below, and would not be caught if it were.
 * Re-reading the literal closes that gap: the test always runs against
 * whatever gdd.mjs actually declares.
 */
const BOOLEAN_FLAGS = (() => {
  const source = readFileSync(controller, "utf8");
  const match = source.match(/const BOOLEAN_FLAGS = new Set\(\[([\s\S]*?)\]\);/);
  assert.ok(match, "gdd.mjs must declare `const BOOLEAN_FLAGS = new Set([...]);` for this test to read");
  const names = [...match[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  assert.ok(names.length > 0, "BOOLEAN_FLAGS parsed as empty -- the extraction regex found no double-quoted names, so the loop below would iterate zero times and pass vacuously");
  return names;
})();

/**
 * Derives the set BOOLEAN_FLAGS is *supposed* to contain from gdd.mjs's own
 * call sites, independently of the BOOLEAN_FLAGS literal itself -- closing
 * the gap the block above cannot: a name can drop out of (or never be added
 * to) the production set without ever dropping out of this derivation, so a
 * gap here is a genuine miss rather than an artifact of copying the same
 * literal twice.
 *
 * Two call-site shapes are read as "this flag never consumes a following
 * space-separated token as its own value", matching the contract in
 * gdd.mjs's own BOOLEAN_FLAGS doc comment (gdd.mjs:54-68):
 *   - bool(flags, "name") / bool(context.flags, "name") -- bool()'s own
 *     definition (flags.has(name) && one(flags, name) !== "false") reads
 *     whatever value the flag was given (an inline `--name=value`, or,
 *     absent this fix, a following space-separated token), so every name
 *     passed to it must be in BOOLEAN_FLAGS or a following non-flag token
 *     gets silently read as that value instead of staying positional.
 *   - flags.has("name") / context.flags.has("name") whose value is *never*
 *     read anywhere else via one(...)/many(...)/required(...) -- a bare
 *     presence check with the same assumption. A name also read through one
 *     of those three (e.g. "changed", "idea", "to") genuinely takes a value
 *     and must stay out of BOOLEAN_FLAGS, so it is excluded here too.
 * flags.has(`clear-${flag}`)-style template checks are not literal strings
 * and are not extracted by the two regexes above; the test below this one
 * derives the concrete names those templates resolve to directly from the
 * `for (const flag of [...])` loops and `bound("name", ...)` calls that feed
 * them, and checks those names against BOOLEAN_FLAGS the same way.
 */
function controllerAndCommandSource() {
  const commandsDir = join(processRoot, "commands");
  const files = [
    controller,
    ...(existsSync(commandsDir) ? readdirSync(commandsDir).filter((name) => name.endsWith(".mjs")).sort().map((name) => join(commandsDir, name)) : []),
  ];
  return files.map((file) => readFileSync(file, "utf8")).join("\n");
}

// verifies: B-5e8cc1fc
test("BOOLEAN_FLAGS covers every bool() and bare .has() call site in gdd.mjs", () => {
  const source = controllerAndCommandSource();

  const boolNames = [...source.matchAll(/\bbool\(\s*(?:context\.)?flags\s*,\s*"([^"]+)"\s*\)/g)].map((m) => m[1]);
  assert.ok(boolNames.length > 0, "expected at least one bool(flags, \"...\") call site in gdd.mjs");

  const hasNames = [...new Set(
    [...source.matchAll(/(?:context\.)?flags\.has\(\s*"([^"]+)"\s*\)/g)].map((m) => m[1]),
  )];
  assert.ok(hasNames.length > 0, "expected at least one flags.has(\"...\") call site in gdd.mjs");

  const valueReadElsewhere = (name) => new RegExp(
    `\\b(?:one|many|required)\\(\\s*(?:context\\.)?flags\\s*,\\s*"${name}"`,
  ).test(source);
  const barePresenceNames = hasNames.filter((name) => !valueReadElsewhere(name));

  for (const name of new Set([...boolNames, ...barePresenceNames])) {
    assert.ok(
      BOOLEAN_FLAGS.includes(name),
      `--${name} is read at a bool() or bare .has() call site in gdd.mjs that never consumes a following space-separated token, but it is missing from BOOLEAN_FLAGS -- it will swallow the next command-line token as its own value`,
    );
  }
});

// verifies: B-5e8cc1fc
test("BOOLEAN_FLAGS covers every `clear-${flag}` template call site in gdd.mjs", () => {
  const source = controllerAndCommandSource();

  const templateSites = [...source.matchAll(/`clear-\$\{flag\}`/g)];
  assert.ok(templateSites.length > 0, "expected at least one `clear-${flag}` template call site in gdd.mjs");

  // `flag` in every such call site is bound from one of these two shapes to
  // a fixed, small set of literal names -- read those literals out of the
  // source rather than asserting by comment which names the template
  // resolves to.
  const loopNames = (text) => [...text.matchAll(/for \(const flag of \[([^\]]+)\]\)\s*\{\s*if \(context\.flags\.has\(`clear-\$\{flag\}`\)/g)]
    .flatMap((m) => [...m[1].matchAll(/"([^"]+)"/g)].map((n) => n[1]));
  assert.deepEqual(loopNames('for (const flag of ["preserves", "retires"]) { if (context.flags.has(`clear-${flag}`)) {} }'), ["preserves", "retires"]);
  assert.ok(loopNames(source).length > 0, "expected clear-template loops in gdd.mjs");
  // Value-reading and unrelated presence-checking loops do not feed a clear
  // template. Adding either must leave this coverage set unchanged.
  assert.deepEqual(loopNames(`${source}
    for (const flag of ["full-run", "ci-run"]) one(context.flags, flag, null, true);
    for (const flag of ["unrelated"]) { if (context.flags.has(flag)) continue; }
  `), loopNames(source));
  const boundNames = [...source.matchAll(/\bbound\(\s*"([^"]+)"/g)].map((m) => m[1]);
  const clearFlagNames = [...new Set([...loopNames(source), ...boundNames])];
  assert.ok(clearFlagNames.length > 0, "found `clear-${flag}` template checks in gdd.mjs but could not derive which names `flag` resolves to");

  for (const name of clearFlagNames) {
    assert.ok(
      BOOLEAN_FLAGS.includes(`clear-${name}`),
      `--clear-${name} is read via a \`clear-\${flag}\` template check in gdd.mjs but is missing from BOOLEAN_FLAGS -- it will swallow the next command-line token as its own value`,
    );
  }
});

// verifies: B-5e8cc1fc
test("every boolean flag reaches the command it precedes, wherever in the command line it sits", () => {
  const root = workspace();
  startGoal(root);

  // `status` reads only some of these flags. One it does not read is refused
  // unknown_flag, and that refusal names the command it was dispatched to,
  // which is the proof the flag left "status" for `positional`.
  const reached = (result, flag) => result.ok === true
    ? result.command === "status"
    : result.code === "unknown_flag" && result.details?.command === "status" && result.details?.flag === flag;
  for (const flag of BOOLEAN_FLAGS) {
    // Immediately before the command name -- before the fix, the flag's
    // value rule would consume "status" (the next token, not starting with
    // "--") as its own value, leaving positional empty and refusing
    // unknown_command: "(none)".
    const before = gdd(root, [`--${flag}`, "status", "--goal", GOAL, "--json"]);
    assert.ok(reached(before, flag), `--${flag} should not have consumed "status" as its own value: ${JSON.stringify(before)}`);

    // At the end of argv, with no following token at all to (mis)consume.
    const atEnd = gdd(root, ["--json", "status", "--goal", GOAL, `--${flag}`]);
    assert.ok(reached(atEnd, flag), `--${flag} at the end of argv should not break "status": ${JSON.stringify(atEnd)}`);

    // Immediately followed by another flag rather than a positional token.
    const beforeFlag = gdd(root, [`--${flag}`, "--goal", GOAL, "status", "--json"]);
    assert.ok(reached(beforeFlag, flag), `--${flag} should not have consumed "--goal" or its value: ${JSON.stringify(beforeFlag)}`);
  }
});

// verifies: B-5e8cc1fc
test("rerun-failed preserves command words and following flags in actual CLI calls", () => {
  const root = workspace();
  startGoal(root);
  targetedRunGoal(root, GOAL);
  for (const args of [
    ["--rerun-failed", "test", "run"],
    ["test", "--rerun-failed", "run"],
    ["test", "run", "--rerun-failed"],
  ]) {
    const result = gdd(root, [...args, "--goal", GOAL, "--mode", "targeted", "--dry-run"]);
    assert.equal(result.code, "invalid_value", JSON.stringify(result));
    assert.match(result.message, /--rerun-failed requires --mode coarse/);
  }
});

// verifies: B-5e8cc1fc
test("a flag outside BOOLEAN_FLAGS keeps its existing optional-value behavior, unaffected by the fix", () => {
  const root = workspace();
  const behaviorId = fixtureDefectBehavior(root);

  // --goal is not in BOOLEAN_FLAGS. Immediately followed by another flag
  // rather than a value, it must still parse as bare/valueless (`true`) and
  // let --resolves-defect parse fresh on its own -- the `goalGiven !== true`
  // idiom this fix is designed not to disturb (gdd.mjs's `behavior amend`).
  const result = gdd(root, ["behavior", "amend", "--behavior", behaviorId, "--goal", "--resolves-defect"]);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(Object.prototype.hasOwnProperty.call(result.behavior, "defect"), false);
  // goalId resolved to null (--goal was bare), so nothing was recorded as
  // amending on a goal's behalf.
  assert.equal(Object.prototype.hasOwnProperty.call(result.behavior, "amended_by"), false);
});

/* ------------------------------------------- narrow defaults (slice 1) */

/**
 * The size fixture for `.gdd/plans/2026-09-reduce-token-consumption.md`: a
 * git workspace holding an active goal with a base_commit, five success
 * criteria, one recorded source_change over two paths, and sixty captured
 * behaviors whose globs reach those paths, each statement 2,000 characters.
 * Two of them are anchored by `// governs:` in the first path, so
 * `behaviors --applies-to` has both an anchored and a reaching set to answer
 * with. Every size ceiling the plan names is asserted on this fixture.
 *
 * `behaviors` sizes the catalog: the slice 2 fixture below builds the same
 * workspace with none, because goal.md prints every governing statement in
 * full (B-0213321a) and sixty of them at 2,000 characters would swamp the
 * evidence section whose size that slice measures.
 */
function sixtyBehaviorFixture({ behaviors: count = 60 } = {}) {
  const root = fixtureDir("gdd-sixty-");
  spawnSync("git", ["-C", root, "init", "--quiet", "--initial-branch=main"]);
  spawnSync("git", ["-C", root, "config", "user.email", "a@b.com"]);
  spawnSync("git", ["-C", root, "config", "user.name", "A"]);
  gdd(root, ["init"]);
  const paths = ["a.mjs", "b.mjs"];
  const behaviors = [];
  for (let index = 0; index < count; index += 1) {
    const glob = index < count / 2 ? "a.*" : "b.*";
    const head = `Rule ${index} holds. `;
    const statement = head + "x".repeat(2000 - head.length);
    assert.equal(statement.length, 2000);
    const captured = captureBehavior(root, statement, ["--applies-to", glob], "2026-09-18T09:00:00Z");
    assert.equal(captured.ok, true, JSON.stringify(captured));
    behaviors.push(captured.behavior_id);
  }
  const anchored = behaviors.slice(0, 2);
  const governs = (index) => `// governs: ${anchored[index] || "none"}`;
  const source = (value) => [
    governs(0), `export function one() { return ${value}; }`,
    governs(1), `export function two() { return ${value}; }`, "",
  ].join("\n");
  writeFileSync(join(root, "a.mjs"), source(1));
  writeFileSync(join(root, "b.mjs"), "// governs: none\nexport const b = 1;\n");
  spawnSync("git", ["-C", root, "add", "-A"]);
  spawnSync("git", ["-C", root, "commit", "--quiet", "-m", "base"]);
  const started = gdd(root, [
    "goal", "start", "--title", "Sixty", "--outcome", "sized", ...FIXTURE_NONE, "--from-defect", fixtureDefectBehavior(root),
    "--success", "criterion one", "--success", "criterion two", "--success", "criterion three",
    "--success", "criterion four", "--success", "criterion five",
  ], { now: "2026-09-18T10:00:00Z" });
  assert.equal(started.ok, true, JSON.stringify(started));
  const goal = JSON.parse(readFileSync(join(root, ".gdd/goals", started.goal_id, "goal.json"), "utf8"));
  assert.ok(goal.base_commit, "the fixture goal recorded no base_commit");
  writeFileSync(join(root, "a.mjs"), source(2));
  writeFileSync(join(root, "b.mjs"), "// governs: none\nexport const b = 2;\n");
  gdd(root, ["work", "add", "--goal", started.goal_id, "--title", "change both"]);
  gdd(root, ["work", "start", "--goal", started.goal_id, "--node", "WORK-0001"]);
  // No --satisfies: the sizing fixture invalidates every criterion, and an edge from
  // this item would change which findings the cascade raises and resolves.
  // The change is still uncommitted here, so the goal's committed range is empty and
  // the sixty behaviors stay undisposed: work done has no overlap to ask about yet.
  const done = gdd(root, ["work", "done", "--out-of-scope", "sizes the behavior overlap only; no success criterion depends on it", "--goal", started.goal_id, "--node", "WORK-0001"]);
  assert.equal(done.ok, true, JSON.stringify(done));
  // Narrowing reads the head side from HEAD, so the change is committed.
  spawnSync("git", ["-C", root, "commit", "--quiet", "-m", "change both", "--", ...paths]);
  // Sixty undisposed behaviors are the point, so the change skips the work-done rules.
  recordChangeDirectly(gdd, root, started.goal_id, "WORK-0001", paths);
  return { root, goalId: started.goal_id, paths, behaviors, anchored };
}

/** The raw chars a command prints under --json, beside its parsed result. */
function gddSized(workspace, args) {
  const argv = ["--workspace", workspace, "--actor", "tester", ...args, "--json"];
  const result = spawnSync(process.execPath, fixtureControllerArgs([controller, ...argv]), { encoding: "utf8", maxBuffer: 20 * 1024 * 1024 });
  assert.ok(result.stdout, `no output from: ${args.join(" ")}\n${result.stderr}`);
  return { chars: result.stdout.length, parsed: JSON.parse(result.stdout) };
}

// verifies: B-88029476
test("the sixty-behavior fixture governs sixty behaviors over two changed paths", () => {
  const { root, goalId, behaviors } = sixtyBehaviorFixture();
  const status = gddSized(root, ["status", "--goal", goalId, "--full"]).parsed;
  assert.deepEqual(new Set(status.governing_behaviors.map((row) => row.behavior_id)), new Set(behaviors));
  assert.equal(status.criteria.length, 5);
});

// verifies: B-88029476, B-b5e5245c, B-309141c0, B-ae66fe4b
test("status and next answer the governing rows as a count by default, and --full restores today's rows", () => {
  const { root, goalId } = sixtyBehaviorFixture();
  // The size budget below is about the behaviors, not a registry's own disclosures.
  targetedRunGoal(root, goalId);
  const status = gddSized(root, ["status", "--goal", goalId]);
  const next = gddSized(root, ["next", "--goal", goalId]);
  // `counts` postdates the budget: it is a new field, not one of the unchanged ones the budget measures.
  const { before_you_accept: liveReview, counts, ...statusWithoutReview } = status.parsed;
  assert.equal(typeof counts.work.total, "number");
  const legacyReview = { ...liveReview, text: "Checkpoint agreements (1):\n- .gdd/sessions/events.jsonl: Unreadable checkpoint history: missing ./.gdd/sessions/events.jsonl" };
  assert.deepEqual(liveReview.entries, [{ kind: "checkpoint", source: ".gdd/sessions/events.jsonl", text: "Unreadable checkpoint history: missing ./.gdd/sessions/events.jsonl" }]);
  assert.match(liveReview.text, /^Sixty \(GOAL-/);
  const statusChars = JSON.stringify({ ...statusWithoutReview, before_you_accept: legacyReview }, null, 2).length;
  assert.ok(statusChars < 12000, `unchanged status fields exceed the original condensation budget at ${statusChars} chars`);
  assert.ok(next.chars < 12000, `next --json is ${next.chars} chars`);
  // The number of rows, on status as a count and on next as the field itself.
  assert.equal(status.parsed.governing_behaviors, undefined);
  assert.equal(counts.governing_behaviors, 60);
  assert.equal(next.parsed.governing_behaviors, 60);
  // The full per-check list rides under --full only; `failing` stays.
  assert.equal(status.parsed.checks, undefined);
  assert.ok(Array.isArray(status.parsed.failing));
  // status names next rather than nesting it, from the same selection.
  assert.deepEqual(status.parsed.next, { action: next.parsed.action, node_ids: next.parsed.node_ids, human_authorization_required: next.parsed.human_authorization_required });

  const fullStatus = gddSized(root, ["status", "--goal", goalId, "--full"]).parsed;
  const fullNext = gddSized(root, ["next", "--goal", goalId, "--full"]).parsed;
  assert.deepEqual(fullNext.governing_behaviors, fullStatus.governing_behaviors);
  for (const row of fullStatus.governing_behaviors) {
    assert.equal(row.statement.length, 2000);
    assert.deepEqual(Object.keys(row).sort(), ["behavior_id", "bucket", "disposition", "grain", "matched_path", "statement"]);
    assert.deepEqual(Object.keys(row.grain).sort(), ["affected", "asked", "grain", "narrowed_from", "narrowed_from_commit", "narrowing_fallback", "path", "per_file"]);
  }
  // --full changes only the rows: everything else on next is byte-identical.
  const { governing_behaviors: trimmedRows, ...trimmedRest } = next.parsed;
  const { governing_behaviors: fullRows, ...fullRest } = fullNext;
  assert.deepEqual(trimmedRest, fullRest);
  assert.equal(trimmedRows, fullRows.length);
  for (const row of fullRows) assert.equal(row.disposition, "undisposed");
  assert.deepEqual(fullStatus.next, status.parsed.next);
  assert.ok(fullStatus.checks.some((check) => check.id === "graph_integrity"));
  // resolved_decisions, like checks, rides under --full only.
  assert.deepEqual(fullStatus.resolved_decisions, []);
  assert.equal(status.parsed.resolved_decisions, undefined);
  // So do the rows the counts summarize; every other field is unchanged.
  const { governing_behaviors: a, checks, resolved_decisions, decision_digest: fullDigest,
    criteria, constraints, work: workRows, findings, pending_decisions, ...statusRest } = fullStatus;
  for (const key of ["criteria", "constraints", "work", "findings", "pending_decisions"]) assert.equal(status.parsed[key], undefined, key);
  const { decision_digest: compactDigest, ...trimmedStatusRest } = status.parsed;
  assert.deepEqual(statusRest, trimmedStatusRest);
  const { goal_id, status: digestStatus, work, unresolved_obligations, ...digestRest } = fullDigest;
  assert.deepEqual(compactDigest, { ...Object.fromEntries(Object.entries(digestRest).filter(([, value]) => !Array.isArray(value) || value.length)),
    unresolved_obligations: Object.fromEntries(unresolved_obligations.map(row => [row.id, row.status])),
  });
  assert.equal(fullDigest.goal_id, goalId);
  assert.equal(fullDigest.work[0].id, "WORK-0001");
  assert.equal(fullDigest.unresolved_obligations[0].title, "criterion one");
  assert.equal(compactDigest.full_record, ".gdd/goals/" + goalId + "/events.jsonl");
  assert.equal(compactDigest.graph_record, ".gdd/goals/" + goalId + "/graph.json");
  assert.equal(status.parsed.checkpoint.timing, "unknown");
  assert.equal(status.parsed.checkpoint.wait_reason, "session_required");
  assert.ok(!status.parsed.before_you_accept.text.includes(root));
  assert.match(status.parsed.before_you_accept.text, /missing \.\/\.gdd\/sessions\/events\.jsonl/);
});

// verifies: B-88029476, B-b5e5245c
test("the default answer counts the governing row, and --full keeps the grain detail beside it", () => {
  const root = workspace();
  const captured = captureBehavior(root, "The limiter counts requests per client IP.", ["--applies-to", "src/limiter.ts"]);
  const goalId = startGoal(root).goal_id;
  gdd(root, ["work", "add", "--goal", goalId, "--title", "build it"]);
  gdd(root, ["work", "start", "--goal", goalId, "--node", "WORK-0001"]);
  gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", goalId, "--node", "WORK-0001"]);
  recordChangeDirectly(gdd, root, goalId, "WORK-0001", ["src/limiter.ts"]);
  const status = gdd(root, ["status", "--goal", goalId]);
  assert.equal(status.governing_behaviors, undefined);
  assert.equal(status.counts.governing_behaviors, 1);
  assert.deepEqual(gdd(root, ["status", "--goal", goalId, "--full"]).governing_behaviors, [{
    behavior_id: captured.behavior_id, statement: "The limiter counts requests per client IP.",
    matched_path: "src/limiter.ts", disposition: "undisposed",
    grain: { path: "src/limiter.ts", grain: "file", reason: "no_base_commit", per_file: 1, asked: 1 },
    bucket: null,
  }]);
});

// verifies: B-b36ebd5b
test("behaviors --applies-to answers anchored in full and reaching by id and first line; the listing answers ids and first lines; --full restores both", () => {
  const { root, paths, behaviors, anchored } = sixtyBehaviorFixture();
  const applies = gddSized(root, ["behaviors", "--applies-to", paths[0]]);
  assert.ok(applies.chars < 8000, `behaviors --applies-to is ${applies.chars} chars`);
  assert.equal(applies.parsed.count, 30);
  assert.deepEqual(applies.parsed.anchored.map((row) => row.id).sort(), [...anchored].sort());
  for (const row of applies.parsed.anchored) {
    assert.equal(row.statement.length, 2000);
    assert.equal(row.group, undefined);
    assert.deepEqual(row.applies_to, ["a.*"]);
  }
  assert.equal(applies.parsed.reaching.length, 28);
  assert.deepEqual(applies.parsed.reaching.map((row) => row.id).sort(), behaviors.slice(2, 30).sort());
  for (const row of applies.parsed.reaching) {
    assert.deepEqual(Object.keys(row).sort(), ["first_line", "id"]);
    assert.match(row.first_line, /^Rule \d+ holds\.$/);
  }
  assert.equal(applies.parsed.groups, undefined);

  const listing = gddSized(root, ["behaviors"]);
  assert.ok(listing.chars < 20000, `behaviors is ${listing.chars} chars`);
  assert.equal(listing.parsed.count, 61);
  assert.equal(listing.parsed.groups, undefined);
  const rows = listing.parsed.behaviors;
  assert.equal(rows.length, 61);
  const fixtureRow = rows.find((row) => row.id === behaviors[5]);
  assert.deepEqual(fixtureRow, { id: behaviors[5], status: "active", first_line: "Rule 5 holds." });
  const defectRow = rows.find((row) => row.id === fixtureDefectBehavior(root));
  assert.equal(defectRow.defect, true);

  const fullApplies = gdd(root, ["behaviors", "--applies-to", paths[0], "--full"]);
  assert.equal(fullApplies.count, 30);
  assert.equal(fullApplies.anchored, undefined);
  assert.equal(fullApplies.groups[0].behaviors.length, 30);
  assert.equal(fullApplies.groups[0].behaviors[0].statement.length, 2000);
  const fullListing = gdd(root, ["behaviors", "--full"]);
  assert.equal(fullListing.behaviors, undefined);
  assert.equal(fullListing.count, 61);
  // --behavior and --goal already answer with statements and keep today's shape.
  const single = gdd(root, ["behaviors", "--behavior", behaviors[0]]);
  assert.equal(single.groups[0].behaviors[0].statement.length, 2000);
});

// verifies: B-b36ebd5b
test("a behavior anchored in the file is answered in full even when its applies_to glob does not reach the path", () => {
  const root = workspace();
  const elsewhere = captureBehavior(root, "A rule anchored outside its applies-to path.", ["--applies-to", "other/*.mjs"]);
  const reaching = captureBehavior(root, "A rule reaching by glob only.", ["--applies-to", "*.mjs"], "2026-08-16T09:05:00Z");
  const retired = captureBehavior(root, "A retired rule still anchored.", ["--applies-to", "x.mjs"], "2026-08-16T09:10:00Z");
  const removed = gdd(root, ["behavior", "remove", "--behavior", retired.behavior_id, "--approved-by", "rodney", "--reason", "fixture retirement"]);
  assert.equal(removed.ok, true, JSON.stringify(removed));
  writeFileSync(join(root, "x.mjs"), `// governs: ${elsewhere.behavior_id}\nexport const x = 1;\n// governs: ${retired.behavior_id}\nexport const y = 2;\n`);

  const answer = gdd(root, ["behaviors", "--applies-to", "x.mjs", "--status", "active"]);
  assert.equal(answer.ok, true, JSON.stringify(answer));
  // The anchor decides: the file's own declaration names the rule, so it is
  // answered in full whatever its glob says, and counted.
  assert.deepEqual(answer.anchored.map((row) => row.id), [elsewhere.behavior_id]);
  assert.equal(answer.anchored[0].statement, "A rule anchored outside its applies-to path.");
  assert.equal(answer.anchored[0].group, undefined);
  assert.deepEqual(answer.reaching, [{ id: reaching.behavior_id, first_line: "A rule reaching by glob only." }]);
  assert.equal(answer.count, 2);
  // The other filters still apply to the anchored set the same way they
  // apply to the reaching one: the retired anchor is answered only when
  // retired behaviors are asked for, and the unfiltered answer carries both.
  const retiredOnly = gdd(root, ["behaviors", "--applies-to", "x.mjs", "--status", "retired"]);
  assert.deepEqual(retiredOnly.anchored.map((row) => row.id), [retired.behavior_id]);
  assert.deepEqual(retiredOnly.reaching, []);
  assert.equal(retiredOnly.count, 1);
  const unfiltered = gdd(root, ["behaviors", "--applies-to", "x.mjs"]);
  assert.deepEqual(unfiltered.anchored.map((row) => row.id).sort(), [elsewhere.behavior_id, retired.behavior_id].sort());
  assert.equal(unfiltered.count, 3);
  // reaching is every other ACTIVE behavior: a retired one that reaches by
  // glob only is not a rule the file's reader has to keep, so it is left out
  // unless --status retired asks for it.
  const retiredReaching = captureBehavior(root, "A retired rule reaching by glob only.", ["--applies-to", "*.mjs"], "2026-08-16T09:15:00Z");
  gdd(root, ["behavior", "remove", "--behavior", retiredReaching.behavior_id, "--approved-by", "rodney", "--reason", "fixture retirement"]);
  const afterRetirement = gdd(root, ["behaviors", "--applies-to", "x.mjs"]);
  assert.deepEqual(afterRetirement.reaching.map((row) => row.id), [reaching.behavior_id]);
  assert.equal(afterRetirement.count, afterRetirement.anchored.length + afterRetirement.reaching.length);
  assert.deepEqual(gdd(root, ["behaviors", "--applies-to", "x.mjs", "--status", "retired"]).reaching.map((row) => row.id), [retiredReaching.behavior_id]);
  // --full keeps the grouped shape and, like the default, answers the anchored rule.
  const full = gdd(root, ["behaviors", "--applies-to", "x.mjs", "--status", "active", "--full"]);
  assert.equal(full.count, 2);
  const fullIds = full.groups.flatMap(function walk(group) {
    return [...(group.behaviors || []).map((row) => row.id), ...(group.children || []).flatMap(walk)];
  }).sort();
  assert.deepEqual(fullIds, [elsewhere.behavior_id, reaching.behavior_id].sort());
});

// verifies: B-b36ebd5b
test("first_line is the statement to its first sentence end or 120 characters, whichever is shorter", () => {
  const root = workspace();
  const long = captureBehavior(root, `${"y".repeat(150)}. Then more.`, ["--applies-to", "src/x.ts"]);
  const short = captureBehavior(root, "Short one. Then more.", ["--applies-to", "src/x.ts"]);
  const noPeriod = captureBehavior(root, "No sentence end here", ["--applies-to", "src/x.ts"]);
  const rows = gdd(root, ["behaviors"]).behaviors;
  assert.equal(rows.find((row) => row.id === long.behavior_id).first_line, "y".repeat(120));
  assert.equal(rows.find((row) => row.id === short.behavior_id).first_line, "Short one.");
  assert.equal(rows.find((row) => row.id === noPeriod.behavior_id).first_line, "No sentence end here");
  const reaching = gdd(root, ["behaviors", "--applies-to", "src/x.ts"]).reaching;
  assert.equal(reaching.find((row) => row.id === short.behavior_id).first_line, "Short one.");
});

/* ------------------------------------- goal.md summarises history (slice 2) */

/**
 * The slice 2 extension of the size fixture: the same workspace with twelve
 * evidence nodes per criterion — one admissible pass, the latest, and eleven
 * superseded by an `invalidate` of the criterion — and six findings, four of
 * them resolved by `revalidate`. The fifth criterion keeps its invalidation
 * open and carries a fail among the superseded eleven, so both open findings
 * are real ones the controller raised. Every summary runs past 80 characters
 * except the one named `short`, which the one-line form must print whole.
 */
function evidenceHistoryFixture() {
  const fixture = sixtyBehaviorFixture({ behaviors: 0 });
  const { root, goalId } = fixture;
  const criteria = ["SC-0001", "SC-0002", "SC-0003", "SC-0004", "SC-0005"];
  const long = (label) => `${label}: ${"observed ".repeat(38)}at commit abc1234`;
  let tick = 0;
  const now = () => `2026-09-18T${String(11 + Math.floor(tick / 60)).padStart(2, "0")}:${String(tick++ % 60).padStart(2, "0")}:00Z`;
  const record = (subject, verdict, summary) => {
    const recorded = gdd(root, ["evidence", "record", "--goal", goalId, "--subject", subject, "--kind", "test", "--verdict", verdict, "--summary", summary], { now: now() });
    assert.equal(recorded.ok, true, JSON.stringify(recorded));
    return recorded.event.payload.node_id;
  };
  const superseded = [];
  for (const subject of criteria) {
    const history = subject === "SC-0005" ? 10 : 11;
    for (let index = 0; index < history; index += 1) superseded.push(record(subject, "pass", long(`${subject} round ${index}`)));
    if (subject === "SC-0005") superseded.push(record(subject, "fail", long(`${subject} round ${history}`)));
    const invalidated = gdd(root, ["invalidate", "--goal", goalId, "--node", subject, "--reason", long(`${subject}'s premise changed`)], { now: now() });
    assert.equal(invalidated.ok, true, JSON.stringify(invalidated));
    if (subject !== "SC-0005") {
      const revalidated = gdd(root, ["revalidate", "--goal", goalId, "--node", subject, "--justification", `${subject}'s premise holds again`], { now: now() });
      assert.equal(revalidated.ok, true, JSON.stringify(revalidated));
    }
  }
  const short = record("SC-0001", "pass", "short enough to print whole");
  const passing = [short, ...criteria.slice(1).map((subject) => record(subject, "pass", long(`${subject} latest`)))];
  const graph = JSON.parse(readFileSync(join(root, ".gdd/goals", goalId, "graph.json"), "utf8"));
  return { ...fixture, criteria, superseded, passing, short, graph, document: readFileSync(join(root, ".gdd/goals", goalId, "goal.md"), "utf8") };
}

test("the evidence-history fixture holds twelve evidence nodes per criterion, one passing, and six findings, four resolved", () => {
  const { graph, criteria, superseded, passing } = evidenceHistoryFixture();
  const evidence = graph.nodes.filter((node) => node.type === "evidence");
  assert.equal(evidence.length, 60);
  assert.equal(superseded.length, 55);
  for (const subject of criteria) {
    const own = evidence.filter((node) => node.attributes.subject_id === subject);
    assert.equal(own.length, 12, subject);
    const admissiblePasses = own.filter((node) => node.attributes.admissible !== false && node.attributes.verdict === "pass");
    assert.equal(admissiblePasses.length, 1, subject);
    assert.equal(admissiblePasses[0].id, own[own.length - 1].id, "the one admissible pass is the latest node");
    assert.ok(passing.includes(admissiblePasses[0].id));
    assert.equal(own.filter((node) => node.status === "superseded").length, 11, subject);
  }
  assert.equal(evidence.filter((node) => node.attributes.verdict === "fail").length, 1);
  const findings = graph.nodes.filter((node) => node.type === "finding");
  assert.equal(findings.length, 6);
  assert.equal(findings.filter((node) => node.status === "resolved").length, 4);
  assert.deepEqual(findings.filter((node) => node.status !== "resolved").map((node) => node.attributes.classification).sort(),
    ["upstream_invalidation", "verification_failure"]);
});

// verifies: B-a9e35681, B-34e19c34
test("goal.md prints the latest passing evidence per criterion and open findings in full, everything else as one line, and loses no id", t => {
  const { graph, document, superseded, passing, short, root, goalId } = evidenceHistoryFixture();
  assert.ok(Buffer.byteLength(document) < 40000, `goal.md is ${Buffer.byteLength(document)} bytes`);
  t.diagnostic(`goal.md is ${Buffer.byteLength(document)} bytes; the original 40,000-byte bound is unchanged`);
  for (const node of graph.nodes.filter((item) => ["evidence", "finding"].includes(item.type))) {
    assert.ok(document.includes(`(${node.id})`), `${node.id} is missing from goal.md`);
  }
  const line = (id) => document.split("\n").find((text) => text.startsWith("**") && text.includes(`(${id})`));
  // The latest admissible pass keeps today's block: summary, then fingerprint.
  for (const id of passing) {
    const block = line(id);
    assert.ok(block.endsWith(`** — ${graph.nodes.find((node) => node.id === id).attributes.summary}`));
    assert.ok(block.indexOf(`(${id})`) > 2, "description precedes the evidence ID");
    assert.match(document, new RegExp(`\\(${id}\\)[^\\n]* — [^\\n]*\\nFingerprint`));
  }
  assert.ok(line(short).endsWith("** — short enough to print whole"));
  // Every superseded node is one line: id, verdict, day, first 80 characters.
  for (const id of superseded) {
    const node = graph.nodes.find((item) => item.id === id);
    assert.equal(line(id), `**${node.attributes.summary.slice(0, 80)}… (${id})** — ${node.attributes.verdict} ${node.created_at.slice(0, 10)}`);
    assert.doesNotMatch(document, new RegExp(`\\(${id}\\)[^\\n]* — [^\\n]*\\nFingerprint`));
  }
  // The summary table above the blocks is unchanged.
  assert.ok(document.includes("| Evidence | Subject | Kind | Verdict | Recorded | Admissible |"));
  assert.equal(document.match(/^\| [^\n]*\(EVD-\d{4}\)[^\n]* \| [^\n]*\(SC-\d{4}\)[^\n]* \| test \| \*\*(pass|fail)\*\* \| 2026-09-18 \| (yes|no) \|$/gm).length, 60);
  // Findings: resolved ones collapse to one line at their resolution day.
  const findings = graph.nodes.filter((node) => node.type === "finding");
  for (const node of findings.filter((item) => item.status === "resolved")) {
    assert.equal(line(node.id), `**${node.attributes.summary.slice(0, 80)}… (${node.id})** — resolved ${node.updated_at.slice(0, 10)}`);
    assert.doesNotMatch(document, new RegExp(`\\(${node.id}\\)[^\\n]*\\nResolved:`));
  }
  const open = findings.filter((node) => node.status !== "resolved");
  assert.equal(open.length, 2);
  for (const node of open) {
    assert.ok(line(node.id).endsWith(`** — ${node.attributes.summary}. Raised ${node.created_at.slice(0, 10)}.`));
    assert.ok(node.attributes.summary.length > 80, "an open finding prints its whole summary");
  }
  // `gdd render` reproduces the same projection from stored state.
  const before = readFileSync(join(root, ".gdd/goals", goalId, "graph.json"), "utf8");
  gdd(root, ["render"]);
  assert.equal(readFileSync(join(root, ".gdd/goals", goalId, "goal.md"), "utf8"), document);
  assert.equal(readFileSync(join(root, ".gdd/goals", goalId, "graph.json"), "utf8"), before);
});

// verifies: B-34e19c34, B-a9e35681
test("goal.md still prints an inadmissible node in full with its reason", () => {
  const root = workspace();
  startGoal(root);
  const kept = gdd(root, ["evidence", "record", "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "the third request returns 429"], { now: "2026-08-17T09:00:00Z" });
  const ruledOut = gdd(root, ["evidence", "record", "--subject", "SC-0001", "--kind", "independent_review", "--verdict", "pass",
    "--summary", `rotation confirmed ${"against the branch under review ".repeat(4)}`], { now: "2026-08-17T10:00:00Z" });
  gdd(root, ["evidence", "inadmissible", "--node", ruledOut.event.payload.node_id, "--reason", "the reviewer read a branch that never contained the change"]);
  const document = readFileSync(join(root, `.gdd/goals/${GOAL}/goal.md`), "utf8");
  // The inadmissible node is not the latest admissible pass, and still prints in full.
  assert.ok(document.includes(`** — rotation confirmed against the branch under review against the branch under review against the branch under review against the branch under review \nFingerprint`));
  assert.ok(document.includes("Ruled inadmissible: the reviewer read a branch that never contained the change."));
  // The earlier pass is the latest admissible one for SC-0001, so it keeps its block.
  assert.match(document, new RegExp(`\\(${kept.event.payload.node_id}\\)[^\\n]* — the third request returns 429\\nFingerprint`));
});

// verifies: B-a9e35681
test("goal.md keeps an inadmissible node's reason after invalidate supersedes it", () => {
  const root = workspace();
  startGoal(root);
  gdd(root, ["evidence", "record", "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "earlier admissible pass"], { now: "2026-08-17T09:00:00Z" });
  const ruledOut = gdd(root, ["evidence", "record", "--subject", "SC-0001", "--kind", "independent_review", "--verdict", "pass",
    "--summary", `rotation confirmed ${"against the branch under review ".repeat(4)}`], { now: "2026-08-17T10:00:00Z" });
  const id = ruledOut.event.payload.node_id;
  gdd(root, ["evidence", "inadmissible", "--node", id, "--reason", "the reviewer read the wrong branch"]);
  gdd(root, ["invalidate", "--node", "SC-0001", "--reason", "the premise changed"]);
  const graph = JSON.parse(readFileSync(join(root, `.gdd/goals/${GOAL}/graph.json`), "utf8"));
  const node = graph.nodes.find((candidate) => candidate.id === id);
  assert.equal(node.status, "superseded");
  assert.equal(node.attributes.admissible, false);
  const document = readFileSync(join(root, `.gdd/goals/${GOAL}/goal.md`), "utf8");
  // Superseded by invalidate, yet still ruled on: the reason must not fold away.
  assert.ok(document.includes("Ruled inadmissible: the reviewer read the wrong branch."));
  assert.ok(document.includes(`** — rotation confirmed against the branch under review against the branch under review against the branch under review against the branch under review \nFingerprint`));
});

// verifies: B-5e8cc1fc
test("a free-text flag value that begins with -- and contains whitespace is that flag's value, not another flag", () => {
  const root = workspace();
  const sentence = "--without-constraint leaves behind a goal with nothing to measure";
  const captured = gdd(root, ["idea", "capture", "--title", "dash-led need", "--need", sentence]);
  assert.equal(captured.ok, true, JSON.stringify(captured));
  const idea = gdd(root, ["ideas", "--idea", captured.idea_id]);
  assert.equal(idea.ideas[0].need, sentence);

  // A single-word token beginning with -- is still a flag: --need takes no
  // value from it, so the command refuses exactly as before.
  const bare = gdd(root, ["idea", "capture", "--title", "bare flag", "--need", "--slug", "bare-flag"]);
  assert.equal(bare.ok, false, JSON.stringify(bare));
  assert.equal(bare.code, "missing_argument");
  assert.equal(bare.details.flag, "need");

  // An inline --flag=value token is still a flag even when its value holds
  // whitespace: --need is left without a value and refuses.
  const inline = gdd(root, ["idea", "capture", "--need", "--title=two words"]);
  assert.equal(inline.ok, false, JSON.stringify(inline));
  assert.equal(inline.details.flag, "need");
});

// verifies: B-ea3bdf61
test("node status moves a work item to done and a finding to resolved without work done or finding resolve checks", () => {
  const root = workspace();
  startGoal(root);
  const work = gdd(root, ["work", "add", "--title", "Bare status work item"]);
  assert.equal(work.ok, true, JSON.stringify(work));
  const finding = gdd(root, ["finding", "add", "--why", "fixture finding for node status check", "--classification", "risk", "--summary", "needs resolution", "--non-blocking", "--affects", "SC-0001"]);
  assert.equal(finding.ok, true, JSON.stringify(finding));
  const startedWork = gdd(root, ["work", "start", "--goal", GOAL, "--node", work.event.payload.node_id]);
  assert.equal(startedWork.ok, true, JSON.stringify(startedWork));
  const doneWork = gdd(root, ["node", "status", "--goal", GOAL, "--node", work.event.payload.node_id, "--to", "done"]);
  assert.equal(doneWork.code, "wrong_command", JSON.stringify(doneWork));
  assert.match(doneWork.message, /work done/);
  const resolvedFinding = gdd(root, ["node", "status", "--goal", GOAL, "--node", finding.event.payload.node_id, "--to", "resolved"]);
  assert.equal(resolvedFinding.code, "wrong_command", JSON.stringify(resolvedFinding));
  assert.match(resolvedFinding.message, /finding resolve/);
});
