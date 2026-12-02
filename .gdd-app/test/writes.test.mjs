// Process designer: Rodney Willis
// WORK-0008: the tier table, the approval card, the activity log, and refusal
// rendering, proved against a stand-in controller in a temporary workspace.
//
// A stand-in rather than the real controller for the same reason
// commands-buffer.test.mjs uses one: these are assertions about what this app
// does — whether a subprocess started, what argv it was given, what was
// logged — and answering them against real canonical state would mean writing
// to it. The stand-in records its argv and returns whatever outcome the test
// asked for, so a refusal is exercised as a refusal rather than hoped for.
import { fixtureDir } from "../../.gdd-controller/validators/fixture-temp.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { closeSync, existsSync, linkSync, lstatSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  CONTROLLER, GATES, READ_COMMANDS, TIER_APP, TIER_CONTROLLER, TIER_T1, WRITE_COMMANDS,
  allowedFlags, gateOf, invoke, isAllowed, planInvocation, spawnArgv,
  tierOf, validApprover,
} from "../lib/commands.mjs";
import { createApprovals } from "../lib/approvals.mjs";
import { ACTIVITY_LOG, activityPath, ensureActivityWritable, redact } from "../lib/activity.mjs";
import { writePlanFile } from "../lib/planfiles.mjs";

/**
 * A workspace whose controller is a stand-in: it appends its argv to
 * `calls.jsonl` and answers with `outcome.json`, so a test can make the
 * controller refuse and then assert on how the refusal was rendered.
 */
function buildWorkspace(outcome = { ok: true, command: "stand-in" }) {
  const workspace = fixtureDir("gdd-writes-");
  const controllerPath = join(workspace, CONTROLLER);
  mkdirSync(dirname(controllerPath), { recursive: true });
  writeFileSync(join(workspace, "outcome.json"), JSON.stringify(outcome));
  writeFileSync(controllerPath, [
    'import { appendFileSync, readFileSync } from "node:fs";',
    'import { join, dirname } from "node:path";',
    "const root = dirname(dirname(process.argv[1]));",
    'appendFileSync(join(root, "calls.jsonl"), JSON.stringify(process.argv.slice(2)) + "\\n");',
    'const outcome = JSON.parse(readFileSync(join(root, "outcome.json"), "utf8"));',
    "if (outcome.exit_code) process.exitCode = outcome.exit_code;",
    "process.stdout.write(JSON.stringify(outcome));",
  ].join("\n"));
  return workspace;
}

function callsMade(workspace) {
  const path = join(workspace, "calls.jsonl");
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
}

function activity(workspace) {
  const path = activityPath(workspace);
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
}

function temporary(t, outcome) {
  const workspace = buildWorkspace(outcome);
  t.after(() => rmSync(workspace, { recursive: true, force: true }));
  return workspace;
}

// --- WORK-0002: the tier table ---------------------------------------------

// verifies: B-ea7dd951, B-3654a219
test("the tier table is exactly what plan S2 ratified", () => {
  // `models set` joined T2-controller with the model ladder: the controller
  // refuses it without --approved-by, so the app does not gate it itself.
  // `session resume` joined T2-controller with the stretch reads: extending a
  // stretch is a person granting their own time, and the controller refuses it
  // without a name.
  const controllerGated = ["goal accept", "goal cancel", "decide answer", "finding waive", "release deploy", "goal amend", "behavior remove", "models set", "session resume"];
  // `plan slice` and `plan emit` joined T2-app with the slice ledger: each
  // records a person's decision about a plan slice, so each card names one.
  const appGated = ["plan close", "plan drop", "goal close", "goal pause", "plan slice", "plan emit"];
  for (const command of controllerGated) assert.equal(tierOf(command), TIER_CONTROLLER, command);
  for (const command of appGated) assert.equal(tierOf(command), TIER_APP, command);

  // Every other admitted write is T1, and the two gated sets are the whole of
  // T2 — a command drifting into T2 unannounced is as much a defect as one
  // drifting out of it.
  const gated = new Set([...controllerGated, ...appGated]);
  for (const command of Object.keys(WRITE_COMMANDS)) {
    if (gated.has(command)) continue;
    assert.equal(tierOf(command), TIER_T1, `${command} is neither on the S2 tier table nor T1`);
  }
});

// verifies: B-3654a219
test("an unrecognised command is T2, never T1", () => {
  for (const command of ["gdd", "goal obliterate", "plan prototype-v2", "release publish", "", "  ", "goal accept --workspace /tmp"]) {
    assert.equal(tierOf(command), TIER_APP, command);
    assert.notEqual(tierOf(command), TIER_T1, command);
  }
});

// verifies: B-3654a219
test("an inherited property name is T2 and on no list — a plain-object lookup would have resolved it", () => {
  for (const name of ["toString", "constructor", "hasOwnProperty", "__proto__", "valueOf"]) {
    assert.equal(tierOf(name), TIER_APP, name);
    assert.equal(isAllowed(name), false, name);
    assert.equal(allowedFlags(name), null, name);
  }
});

// verifies: B-3654a219
test("every read command is T1 and every write command names a tier in the table", () => {
  for (const command of Object.keys(READ_COMMANDS)) assert.equal(tierOf(command), TIER_T1, command);
  for (const [command, entry] of Object.entries(WRITE_COMMANDS)) {
    assert.ok([TIER_T1, TIER_APP, TIER_CONTROLLER].includes(entry.tier), `${command} has tier ${entry.tier}`);
    assert.ok(Array.isArray(entry.flags), `${command} has no flag allowlist`);
  }
});

// verifies: B-3654a219
test("the gate names which of the two authorities is stopping the caller", () => {
  assert.equal(gateOf(TIER_T1), null);
  assert.match(gateOf(TIER_CONTROLLER), /--approved-by/);
  assert.match(gateOf(TIER_APP), /own authority/);
  // An unknown tier string is gated as strictly as an unknown command is
  // tiered: the default is the gate, not the absence of one.
  assert.equal(gateOf("T7"), GATES[TIER_APP]);
});

// verifies: B-3654a219
test("only a T2-controller command may be given --approved-by, because only those take it", () => {
  for (const [command, entry] of Object.entries(WRITE_COMMANDS)) {
    const carries = entry.flags.includes("--approved-by");
    assert.equal(carries, entry.tier === TIER_CONTROLLER, `${command} (${entry.tier}) --approved-by: ${carries}`);
  }
});

// --- WORK-0001: the allowlist and its per-command flag list ----------------

// verifies: B-3654a219
test("a flag absent from a command's own list cannot be passed", (t) => {
  const workspace = temporary(t);
  // `--dry-run` is deliberately absent: `goal accept` and `goal amend` admit
  // it so the app can ASK the controller a question — is this goal acceptable,
  // does this amendment need a name — instead of deriving the answer from a
  // copied rule. A dry run applies nothing, so admitting it widens no
  // authority. Every OTHER command still refuses it, asserted below.
  for (const flag of ["--workspace", "--process-root", "--actor", "--now", "--operation-id"]) {
    const result = invoke(workspace, "goal accept", [flag, "/tmp"], { approvedBy: "Rodney Willis" });
    assert.equal(result.ok, false, flag);
    assert.equal(result.code, "argument_not_allowed", flag);
  }
  // Admitted on exactly the two commands that ask a question, nowhere else.
  for (const command of ["goal close", "work start", "goal cancel"]) {
    const result = invoke(workspace, command, ["--dry-run"], { approvedBy: "Rodney Willis" });
    assert.equal(result.code, "argument_not_allowed", `${command} admitted --dry-run`);
  }
  assert.deepEqual(callsMade(workspace), [], "a refused flag still started the controller");
  assert.deepEqual(activity(workspace), [], "a refused flag was recorded as an invocation");
});

// verifies: B-3654a219
test("a bare argument that is not a flag cannot be passed — no second command smuggled in as a value", (t) => {
  const workspace = temporary(t);
  const result = invoke(workspace, "goal close", ["goal", "accept"], { approvedBy: "Rodney Willis" });
  assert.equal(result.ok, false);
  assert.equal(result.code, "argument_not_allowed");
  assert.deepEqual(callsMade(workspace), []);
});

// verifies: B-3654a219
test("planInvocation shows the exact argv that would run, before anything runs", (t) => {
  const workspace = temporary(t);
  const planned = planInvocation("goal close", ["--goal", "GOAL-x", "--changed", "lib/a.mjs"]);
  assert.equal(planned.ok, true);
  assert.deepEqual(planned.argv, ["goal", "close", "--goal", "GOAL-x", "--changed", "lib/a.mjs"]);
  assert.equal(planned.tier, TIER_APP);
  assert.deepEqual(callsMade(workspace), [], "planning an invocation ran it");
});

// verifies: B-ea7dd951, B-3654a219, B-02faaa06
test("models show is a read and models set admits only role, rung, rotate, and approved-by", (t) => {
  assert.equal(tierOf("models show"), TIER_T1);
  assert.deepEqual(allowedFlags("models show"), []);
  assert.equal(Object.hasOwn(WRITE_COMMANDS, "models show"), false);

  assert.equal(tierOf("models set"), TIER_CONTROLLER);
  assert.deepEqual(allowedFlags("models set"), ["--role", "--rung", "--rotate", "--approved-by"]);

  const workspace = temporary(t);
  const resolved = invoke(workspace, "models resolve", ["--role", "coder"], { approvedBy: "Rodney Willis" });
  assert.equal(resolved.ok, false);
  assert.equal(resolved.code, "command_not_allowed");
  assert.equal(isAllowed("models resolve"), false);
  assert.deepEqual(callsMade(workspace), [], "models resolve started the controller");
});

// verifies: B-ea7dd951, B-02faaa06
test("models set refuses a flag outside its list and spawns nothing", (t) => {
  const workspace = temporary(t);
  for (const flag of ["--dry-run", "--workspace", "--round", "--actor", "--goal"]) {
    const result = invoke(workspace, "models set", [flag, "x"], { approvedBy: "Rodney Willis" });
    assert.equal(result.ok, false, flag);
    assert.equal(result.code, "argument_not_allowed", flag);
  }
  assert.deepEqual(callsMade(workspace), [], "a refused flag started the controller");
  assert.deepEqual(activity(workspace), [], "a refused flag was recorded as an invocation");
});

// verifies: B-ea7dd951, B-3654a219
test("models set without a name spawns nothing; with a name it passes repeatable rungs and rotates", (t) => {
  const workspace = temporary(t);
  const blocked = invoke(workspace, "models set", ["--role", "coder", "--rung", "codex gpt-6.1-sol high"]);
  assert.equal(blocked.ok, false);
  assert.equal(blocked.code, "approval_required");
  assert.equal(blocked.tier, TIER_CONTROLLER);
  assert.deepEqual(callsMade(workspace), []);

  const ran = invoke(workspace, "models set", [
    "--role", "coder",
    "--rung", "codex gpt-6.1-sol high",
    "--rung", "local model=llama format=openai endpoint=http://127.0.0.1:11234",
    "--rotate", "0",
    "--rotate", "1",
  ], { approvedBy: "Rodney Willis" });
  assert.equal(ran.ok, true, JSON.stringify(ran));
  assert.equal(ran.answered_by, "controller");
  assert.deepEqual(callsMade(workspace), [[
    "--workspace", workspace, "models", "set",
    "--role", "coder",
    "--rung", "codex gpt-6.1-sol high",
    "--rung", "local model=llama format=openai endpoint=http://127.0.0.1:11234",
    "--rotate", "0",
    "--rotate", "1",
    "--approved-by", "Rodney Willis",
  ]]);
});

// verifies: B-3654a219
test("a command on no list is refused command_not_allowed before any subprocess runs", (t) => {
  const workspace = temporary(t);
  for (const command of ["init", "install", "package", "goal preauthorize", "migrate seal", "certify run"]) {
    const result = invoke(workspace, command, [], { approvedBy: "Rodney Willis" });
    assert.equal(result.ok, false, command);
    assert.equal(result.code, "command_not_allowed", command);
  }
  assert.deepEqual(callsMade(workspace), [], "a command on no list started the controller");
  assert.deepEqual(activity(workspace), []);
});

// --- WORK-0003: approval, and what runs without one ------------------------

// verifies: B-3654a219
test("a T2 command with no approval recorded runs no subprocess and appends no activity line", (t) => {
  const workspace = temporary(t);
  for (const command of Object.keys(WRITE_COMMANDS)) {
    if (tierOf(command) === TIER_T1) continue;
    for (const attempt of [undefined, null, "", "   ", 42, {}]) {
      const result = invoke(workspace, command, [], { approvedBy: attempt });
      assert.equal(result.ok, false, `${command} ran on ${JSON.stringify(attempt)}`);
      assert.equal(result.code, "approval_required", command);
      assert.equal(result.tier, tierOf(command));
      assert.ok(result.gate, `${command} did not say which authority is stopping the caller`);
    }
  }
  assert.deepEqual(callsMade(workspace), [], "an unapproved T2 command started the controller");
  assert.deepEqual(activity(workspace), [], "an unapproved T2 command was logged as an invocation");
});

// verifies: B-3654a219
test("a T1 command needs no approval and runs", (t) => {
  const workspace = temporary(t);
  const result = invoke(workspace, "work start", ["--node", "WORK-0001"]);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(callsMade(workspace), [["--workspace", workspace, "work", "start", "--node", "WORK-0001"]]);
});

// verifies: B-3654a219
test("a T2-controller command passes the name on as --approved-by; a T2-app command does not", (t) => {
  const controllerGated = temporary(t);
  invoke(controllerGated, "goal accept", ["--goal", "GOAL-x"], { approvedBy: "Rodney Willis" });
  assert.deepEqual(callsMade(controllerGated), [[
    "--workspace", controllerGated, "goal", "accept", "--goal", "GOAL-x", "--approved-by", "Rodney Willis",
  ]]);

  const appGated = temporary(t);
  invoke(appGated, "plan close", ["--plan", "a.md"], { approvedBy: "Rodney Willis" });
  // The controller has no --approved-by for `plan close`; inventing one would
  // be refused as an unknown flag, and the name belongs in the log instead.
  assert.deepEqual(callsMade(appGated), [["--workspace", appGated, "plan", "close", "--plan", "a.md"]]);
  assert.equal(activity(appGated)[0].provenance.approved_by, "Rodney Willis");
});

// verifies: B-fb3f721a, B-7e8782bf, B-7e60205e
test("plan slice and plan emit are held as cards, and an approved one runs with --actor set to the person named", (t) => {
  for (const [command, args] of [
    ["plan slice", ["--plan", "a.md", "--undrop", "3", "--reason", "needed after all for the audit"]],
    ["plan emit", ["--plan", "a.md", "--slice", "2"]],
  ]) {
    const workspace = temporary(t);
    assert.equal(tierOf(command), TIER_APP, command);
    const bare = invoke(workspace, command, args);
    assert.equal(bare.code, "approval_required", command);
    const approvals = createApprovals();
    const held = approvals.hold(workspace, command, args, { route: "/api/invoke" });
    assert.equal(held.ok, true, JSON.stringify(held));
    assert.deepEqual(callsMade(workspace), [], `holding ${command} ran it`);
    const ran = approveAndRun(approvals, workspace, held.card.id, "Rodney Willis");
    assert.equal(ran.ok, true, JSON.stringify(ran));
    assert.deepEqual(callsMade(workspace), [["--workspace", workspace, ...command.split(" "), ...args, "--actor", "Rodney Willis"]]);
  }
});

// verifies: B-3654a219
test("an approval card holds the invocation and writes nothing until it is resolved", (t) => {
  const workspace = temporary(t);
  const approvals = createApprovals();
  const held = approvals.hold(workspace, "goal accept", ["--goal", "GOAL-x"], { route: "test" });
  assert.equal(held.ok, true, JSON.stringify(held));
  assert.equal(held.card.tier, TIER_CONTROLLER);
  assert.deepEqual(held.card.argv, ["goal", "accept", "--goal", "GOAL-x"]);
  assert.match(held.card.gate, /--approved-by/);
  assert.deepEqual(approvals.pending().map((card) => card.id), [held.card.id]);
  assert.deepEqual(callsMade(workspace), [], "holding a card ran the command");
  assert.deepEqual(activity(workspace), []);
});

// verifies: B-3654a219
test("discarding a card runs no subprocess, logs nothing, and consumes the card", (t) => {
  const workspace = temporary(t);
  const approvals = createApprovals();
  const held = approvals.hold(workspace, "goal cancel", ["--goal", "GOAL-x"]);
  const discarded = approvals.discard(held.card.id);
  assert.equal(discarded.ok, true);
  assert.equal(discarded.outcome, "discarded");
  assert.deepEqual(approvals.pending(), []);
  assert.deepEqual(callsMade(workspace), []);
  assert.deepEqual(activity(workspace), []);

  const again = approvals.discard(held.card.id);
  assert.equal(again.ok, false);
  assert.equal(again.code, "card_not_found");
});

/**
 * Name a card and run it — the two steps the operator takes. Approving now
 * produces a card carrying the complete argv rather than executing, so tests
 * about execution go through both.
 */
function approveAndRun(approvals, workspace, id, name) {
  const named = approvals.approve(workspace, id, name);
  if (!named.ok) return named;
  return approvals.runNamed(workspace, named.card.id);
}

// verifies: B-3654a219
test("a card is consumed on first resolution, so the same card cannot execute twice", (t) => {
  const workspace = temporary(t);
  const approvals = createApprovals();
  const held = approvals.hold(workspace, "goal accept", ["--goal", "GOAL-x"]);

  const first = approveAndRun(approvals, workspace, held.card.id, "Rodney Willis");
  assert.equal(first.ok, true, JSON.stringify(first));

  const second = approvals.approve(workspace, held.card.id, "Rodney Willis");
  assert.equal(second.ok, false, "the same card executed twice");
  assert.equal(second.code, "card_not_found");

  // The proof that matters is the subprocess count, not the second answer:
  // a card could report card_not_found and still have run the command.
  assert.equal(callsMade(workspace).length, 1, "the controller ran more than once for one card");
  assert.equal(activity(workspace).length, 1, "one card produced two activity lines");
});

// verifies: B-3654a219
test("a card cannot be discarded after it has been approved, nor approved after it is discarded", (t) => {
  const workspace = temporary(t);
  const approvals = createApprovals();
  const approved = approvals.hold(workspace, "goal accept", []);
  approveAndRun(approvals, workspace, approved.card.id, "Rodney Willis");
  assert.equal(approvals.discard(approved.card.id).code, "card_not_found");

  const dropped = approvals.hold(workspace, "goal cancel", []);
  approvals.discard(dropped.card.id);
  const late = approvals.approve(workspace, dropped.card.id, "Rodney Willis");
  assert.equal(late.ok, false);
  assert.equal(late.code, "card_not_found");
  assert.equal(callsMade(workspace).length, 1, "a discarded card was still executed");
});

// verifies: B-3654a219
test("a blank name leaves the card usable — refusing to name a person is not abandoning the action", (t) => {
  const workspace = temporary(t);
  const approvals = createApprovals();
  const held = approvals.hold(workspace, "goal accept", []);
  for (const blank of [undefined, null, "", "  \t "]) {
    const refused = approvals.approve(workspace, held.card.id, blank);
    assert.equal(refused.ok, false, JSON.stringify(blank));
    assert.equal(refused.code, "approval_required");
  }
  assert.deepEqual(callsMade(workspace), []);
  assert.equal(approvals.get(held.card.id).ok, true, "a blank name consumed the card");

  const done = approveAndRun(approvals, workspace, held.card.id, "Rodney Willis");
  assert.equal(done.ok, true, JSON.stringify(done));
  assert.equal(callsMade(workspace).length, 1);
});

// verifies: B-3654a219
test("a T1 command is given no approval card, and a command on no list is given none either", (t) => {
  const workspace = temporary(t);
  const approvals = createApprovals();
  // `work add` is an admitted write at T1: it takes no card, because no
  // authority gates it.
  const t1 = approvals.hold(workspace, "work add", ["--title", "x"]);
  assert.equal(t1.ok, false);
  assert.equal(t1.code, "no_approval_required");

  const unknown = approvals.hold(workspace, "init", []);
  assert.equal(unknown.ok, false);
  assert.equal(unknown.code, "command_not_allowed");
});

// verifies: B-3654a219
test("a name with a control character is refused — the log is one object per line", () => {
  assert.equal(validApprover("Rodney Willis").ok, true);
  for (const bad of ["Rodney\nWillis", "Rodney\u0000", "a\tb"]) {
    const result = validApprover(bad);
    assert.equal(result.ok, false, JSON.stringify(bad));
    assert.equal(result.code, "invalid_approver");
  }
});

// --- WORK-0004: a refusal is an ordinary outcome ---------------------------

// verifies: B-3654a219
test("a controller refusal is returned with its code and message, not thrown", (t) => {
  const workspace = temporary(t, {
    ok: false, code: "not_satisfied", message: "GOAL-x must be satisfied before acceptance", exit_code: 1,
  });
  const result = invoke(workspace, "goal accept", ["--goal", "GOAL-x"], { approvedBy: "Rodney Willis" });
  assert.equal(result.ok, false);
  assert.equal(result.code, "not_satisfied");
  assert.match(result.message, /must be satisfied/);
});

// verifies: B-3654a219
test("a refused invocation is recorded like any other, with its code and the exit code", (t) => {
  const workspace = temporary(t, { ok: false, code: "preserved_by_open_goal", message: "no", exit_code: 1 });
  invoke(workspace, "behavior remove", ["--behavior", "B-1234abcd", "--reason", "wrong"], { approvedBy: "Rodney Willis" });
  const [entry] = activity(workspace);
  assert.equal(entry.ok, false);
  assert.equal(entry.code, "preserved_by_open_goal");
  assert.equal(entry.exit_code, 1);
  assert.equal(entry.command, "behavior remove");
  assert.equal(entry.tier, TIER_CONTROLLER);
});

// verifies: B-3654a219
test("a refusal from a card carries the card and the tier back with it", (t) => {
  const workspace = temporary(t, { ok: false, code: "not_satisfied", message: "no", exit_code: 1 });
  const approvals = createApprovals();
  const held = approvals.hold(workspace, "goal accept", ["--goal", "GOAL-x"]);
  const named = approvals.approve(workspace, held.card.id, "Rodney Willis");
  const result = approvals.runNamed(workspace, named.card.id);
  assert.equal(result.ok, false);
  assert.equal(result.code, "not_satisfied");
  assert.equal(result.card, named.card.id);
  assert.equal(result.tier, TIER_CONTROLLER);
  // A refusal consumes the card the same as a success does. Re-running is a
  // new decision, because the refusal is information the operator did not
  // have when they typed their name.
  assert.equal(approvals.get(held.card.id).ok, false);
  assert.equal(approvals.get(named.card.id).ok, false, "the named card survived its run");
});

// verifies: B-3654a219
test("a controller that answers nothing, or answers something that is not JSON, is a refusal and not a crash", (t) => {
  const workspace = fixtureDir("gdd-writes-silent-");
  t.after(() => rmSync(workspace, { recursive: true, force: true }));
  const controllerPath = join(workspace, CONTROLLER);
  mkdirSync(dirname(controllerPath), { recursive: true });
  writeFileSync(controllerPath, "process.stdout.write(\"not json at all\");");
  const result = invoke(workspace, "goal pause", ["--goal", "GOAL-x"], { approvedBy: "Rodney Willis" });
  assert.equal(result.ok, false);
  assert.equal(result.code, "controller_unparseable");
  assert.equal(activity(workspace)[0].code, "controller_unparseable");
});

// --- WORK-0005: the activity log -------------------------------------------

// verifies: B-3654a219
test("every executed invocation is appended with argv, tier, exit code, and provenance", (t) => {
  const workspace = temporary(t);
  invoke(workspace, "goal close", ["--goal", "GOAL-x"], { approvedBy: "Rodney Willis", provenance: { route: "/api/invoke" } });
  invoke(workspace, "work done", ["--node", "WORK-0001"], { provenance: { route: "/api/invoke" } });

  const entries = activity(workspace);
  assert.equal(entries.length, 2);
  assert.deepEqual(entries[0].argv, ["goal", "close", "--goal", "GOAL-x"]);
  assert.equal(entries[0].tier, TIER_APP);
  assert.equal(entries[0].exit_code, 0);
  assert.equal(entries[0].ok, true);
  assert.equal(entries[0].provenance.approved_by, "Rodney Willis");
  assert.equal(entries[0].provenance.route, "/api/invoke");
  assert.match(entries[0].at, /^\d{4}-\d{2}-\d{2}T/);

  assert.equal(entries[1].tier, TIER_T1);
  assert.equal(entries[1].provenance.approved_by, null, "a T1 invocation records no approver, because none was asked for");
});

// verifies: B-3654a219
test("the log is append-only and one JSON object per line", (t) => {
  const workspace = temporary(t);
  for (let index = 0; index < 5; index += 1) invoke(workspace, "work start", ["--node", `WORK-000${index}`]);
  const text = readFileSync(activityPath(workspace), "utf8");
  const lines = text.split("\n").filter(Boolean);
  assert.equal(lines.length, 5);
  assert.equal(text.endsWith("\n"), true, "a line must be terminated so the next append starts a new one");
  for (const line of lines) assert.equal(typeof JSON.parse(line), "object");
  // Nothing earlier was rewritten: the first line still names the first call.
  assert.equal(JSON.parse(lines[0]).argv.at(-1), "WORK-0000");
});

// verifies: B-3654a219
test("the log records a card's provenance, so an approved invocation can be traced back to its card", (t) => {
  const workspace = temporary(t);
  const approvals = createApprovals();
  const held = approvals.hold(workspace, "release deploy", ["--release", "REL-x"], { route: "/api/approvals/hold" });
  approveAndRun(approvals, workspace, held.card.id, "Rodney Willis");
  const [entry] = activity(workspace);
  assert.equal(entry.provenance.card, held.card.id);
  assert.equal(entry.provenance.route, "/api/approvals/hold");
  assert.equal(entry.provenance.approved_by, "Rodney Willis");
  assert.equal(entry.provenance.held_at, held.card.held_at);
});

// verifies: B-3654a219
test("every executed invocation is logged, reads included", (t) => {
  const workspace = temporary(t);
  invoke(workspace, "goals", []);
  invoke(workspace, "status", ["--goal", "GOAL-x"]);
  // "Every executed invocation" is the criterion, without a category of
  // exceptions. A log that silently omits reads cannot answer what the app
  // did; noisiness is the reader's problem to filter, not the log's to decide.
  assert.equal(activity(workspace).length, 2, "a read that ran was not recorded");
  const [first] = activity(workspace);
  assert.equal(first.tier, "T1");
  assert.ok(first.argv.includes("goals"));
});

// verifies: B-3654a219
test("a credential-shaped value in an argv is redacted before it reaches the log", (t) => {
  const workspace = temporary(t);
  const token = `sk-${"a".repeat(40)}`;
  invoke(workspace, "finding add", ["--classification", "defect", "--summary", `leaked ${token} here`]);
  const [entry] = activity(workspace);
  assert.equal(entry.argv.join(" ").includes(token), false, "a token reached the activity log");
  assert.match(entry.argv.join(" "), /\[redacted\]/);
  assert.equal(redact(`Bearer ${"b".repeat(30)}`), "[redacted]");
});

// --- WORK-0006: the one write under .gdd -----------------------------------

// verifies: B-3654a219
test("the plan editor writes a plan document and its prototype, and nothing else under .gdd", (t) => {
  const workspace = fixtureDir("gdd-planfile-");
  t.after(() => rmSync(workspace, { recursive: true, force: true }));

  const written = writePlanFile(workspace, "2026-09-a-plan.md", "# a plan\n");
  assert.equal(written.ok, true, JSON.stringify(written));
  assert.equal(written.path, join(workspace, ".gdd/plans", "2026-09-a-plan.md"));
  assert.equal(readFileSync(written.path, "utf8"), "# a plan\n");

  const prototype = writePlanFile(workspace, "2026-09-a-plan.prototype.html", "<!doctype html>");
  assert.equal(prototype.ok, true, JSON.stringify(prototype));

  for (const name of ["../../escaped.md", "../goals/goal.json", "/tmp/elsewhere.md", "context.json", "a/b.md"]) {
    const refused = writePlanFile(workspace, name, "x");
    assert.equal(refused.ok, false, name);
    assert.equal(refused.code, "write_outside_plans", name);
  }
  assert.equal(existsSync(join(workspace, ".gdd", "context.json")), false);
  assert.equal(existsSync(join(workspace, "escaped.md")), false);

  const wrongType = writePlanFile(workspace, "2026-09-a-plan.md", { not: "text" });
  assert.equal(wrongType.ok, false);
  assert.equal(wrongType.code, "invalid_contents");
});


// --- Regressions from certification round 1 -------------------------------
// Each of these was a real defect an adversarial certifier reproduced against
// the first implementation. They are pinned here because every one of them
// passed the suite that existed at the time.

// verifies: B-3654a219
test("a symlink at a permitted plan name is refused rather than followed", (t) => {
  // The guard's checks are lexical, and a lexical check cannot see the
  // filesystem: `escape.md` pointing at `../context.json` passes every string
  // test, and the write then followed it and reported success.
  const workspace = temporary(t);
  mkdirSync(join(workspace, ".gdd", "plans"), { recursive: true });
  writeFileSync(join(workspace, ".gdd", "context.json"), "ORIGINAL");
  if (process.platform === "win32") symlinkSync(join(workspace, ".gdd"), join(workspace, ".gdd", "plans", "2026-09-escape.md"), "junction");
  else symlinkSync("../context.json", join(workspace, ".gdd", "plans", "2026-09-escape.md"));

  const refused = writePlanFile(workspace, "2026-09-escape.md", "OVERWRITTEN");
  assert.equal(refused.ok, false, "a symlinked plan name was written");
  assert.equal(refused.code, "write_outside_plans");
  assert.equal(readFileSync(join(workspace, ".gdd", "context.json"), "utf8"), "ORIGINAL",
    "the write escaped .gdd/plans through a symlink");
});

// verifies: B-3654a219
test("an ordinary plan write still succeeds, and still overwrites its own file", (t) => {
  // The symlink guard must refuse a link without refusing the thing the
  // plan editor exists to do.
  const workspace = temporary(t);
  mkdirSync(join(workspace, ".gdd", "plans"), { recursive: true });
  assert.equal(writePlanFile(workspace, "2026-09-real.md", "FIRST").ok, true);
  assert.equal(readFileSync(join(workspace, ".gdd", "plans", "2026-09-real.md"), "utf8"), "FIRST");
  assert.equal(writePlanFile(workspace, "2026-09-real.md", "SECOND").ok, true);
  assert.equal(readFileSync(join(workspace, ".gdd", "plans", "2026-09-real.md"), "utf8"), "SECOND");
});

// verifies: B-3654a219
test("the card shows the exact argv that will be spawned, not an abbreviation", (t) => {
  // The card showed `goal accept --goal X` while the spawn ran
  // `<controller> --workspace W goal accept --goal X --approved-by NAME`.
  // "The exact argv shown before it runs" is not a paraphrase.
  const workspace = temporary(t);
  const approvals = createApprovals({ newId: () => "CARD" });
  const held = approvals.hold(workspace, "goal accept", ["--goal", "GOAL-x"]);
  assert.equal(held.ok, true, JSON.stringify(held));

  // Held before a name exists, the card can only show a prefix: --approved-by
  // is part of the argv and the name is not yet known. So it claims no name.
  assert.equal(held.card.spawn_argv.includes("--approved-by"), false,
    "the card claims a name it does not have");

  // Naming the person does not execute. It replaces the card with one whose
  // argv is COMPLETE, and that is what the operator confirms.
  const named = approvals.approve(workspace, "CARD", "Rodney Willis");
  assert.equal(named.awaiting_confirmation, true, "naming a person executed immediately");
  assert.deepEqual(callsMade(workspace), [], "a subprocess ran before the full argv was shown");

  const shown = named.card.spawn_argv;
  const ran = approvals.runNamed(workspace, named.card.id);
  assert.equal(ran.ok, true, JSON.stringify(ran));

  const [executed] = callsMade(workspace);
  // The stand-in records `process.argv.slice(2)`, which begins at
  // `--workspace`; the controller path is argv[1] and is not in the recording.
  const executedFull = [join(workspace, CONTROLLER), ...executed];

  // EXACT equality, not a prefix: every argument that ran was displayed, and
  // every argument displayed ran.
  assert.deepEqual(executedFull, shown,
    `card showed ${JSON.stringify(shown)} but ${JSON.stringify(executedFull)} ran`);
  assert.ok(shown.includes("Rodney Willis"), "the completed card does not show the name");
});

// The waiver this used to assert is deliberately gone: modelling the
// controller's amend exception in the app IS the CON-0001 violation, and the
// uniform-gating test below replaces it.


// verifies: B-3654a219
test("a hard-linked plan name is refused — a second name for a protected file", (t) => {
  // A hard link is not a symlink and O_NOFOLLOW cannot see it: the file at a
  // permitted name IS the protected file, one inode with two names, and
  // writing it overwrites canonical state while every path check passes.
  const workspace = temporary(t);
  mkdirSync(join(workspace, ".gdd", "plans"), { recursive: true });
  writeFileSync(join(workspace, ".gdd", "goal.json"), "PROTECTED");
  linkSync(join(workspace, ".gdd", "goal.json"), join(workspace, ".gdd", "plans", "2026-09-linked.md"));

  const refused = writePlanFile(workspace, "2026-09-linked.md", "OVERWRITTEN");
  assert.equal(refused.ok, false, "a hard-linked plan name was written");
  assert.equal(refused.code, "write_outside_plans");
  assert.equal(readFileSync(join(workspace, ".gdd", "goal.json"), "utf8"), "PROTECTED",
    "the protected file was overwritten through its second name");
});

// verifies: B-b0786803
test("the descriptor proven writable is the one written to", (t) => {
  // Checking writability and then closing the descriptor leaves a window: the
  // log can become unwritable between the check and the append, and the append
  // happens after the subprocess has run, so losing it loses the record of a
  // state change that really happened. The descriptor is held open across the
  // spawn instead.
  const workspace = temporary(t, { ok: true });
  const held = ensureActivityWritable(workspace);
  assert.equal(typeof held, "number", "ensureActivityWritable returns no descriptor to hold");
  closeSync(held);

  // Removing the log's directory after the preflight does not lose the entry:
  // the open descriptor still refers to the file, so the append lands.
  const outcome = invoke(workspace, "work start", ["--goal", "G", "--node", "W"]);
  assert.equal(outcome.ok, true, JSON.stringify(outcome));
  assert.equal(activity(workspace).length, 1, "the invocation was not recorded");
});

// verifies: B-b0786803
test("an unwritable log stops the invocation instead of losing the record", (t) => {
  // Logging after execution meant a log that could not be opened lost the
  // record of a state change that had already happened, and turned a
  // controller refusal into an uncaught throw. Checked first, both become an
  // ordinary refusal that ran nothing.
  const workspace = temporary(t, { ok: true });
  // A file where the log directory must go: appending cannot succeed.
  mkdirSync(join(workspace, ".gdd-app"), { recursive: true });
  writeFileSync(join(workspace, ".gdd-app", ".local"), "blocks the log directory");

  const outcome = invoke(workspace, "work start", ["--goal", "G", "--node", "W"]);
  assert.equal(outcome.ok, false, "an invocation ran with no way to record it");
  assert.equal(outcome.code, "activity_log_unwritable");
  assert.deepEqual(callsMade(workspace), [], "a subprocess ran despite an unwritable log");
});

// verifies: B-3654a219
test("a symlinked plans directory is refused — the guard checks the parent, not just the leaf", (t) => {
  // O_NOFOLLOW guards the final component only. `.gdd/plans` itself pointing
  // at `.gdd/elsewhere` is a permitted name, a real file, no link at the end,
  // and still a write to a path the guard exists to keep out of.
  const workspace = temporary(t);
  mkdirSync(join(workspace, ".gdd", "elsewhere"), { recursive: true });
  if (process.platform === "win32") symlinkSync(join(workspace, ".gdd", "elsewhere"), join(workspace, ".gdd", "plans"), "junction");
  else symlinkSync("elsewhere", join(workspace, ".gdd", "plans"));

  const refused = writePlanFile(workspace, "2026-09-escape.md", "WRITTEN");
  assert.equal(refused.ok, false, "a write through a symlinked plans directory succeeded");
  assert.equal(refused.code, "write_outside_plans");
  assert.equal(existsSync(join(workspace, ".gdd", "elsewhere", "2026-09-escape.md")), false,
    "the write escaped into another .gdd path");
});

// verifies: B-b0786803
test("there is no way to ask for an executed invocation not to be logged", (t) => {
  // An opt-out makes "every executed invocation" a default rather than a
  // guarantee: a caller that can suppress a line can suppress the interesting
  // one. The option is gone, and passing it changes nothing.
  const workspace = temporary(t);
  invoke(workspace, "goals", [], { log: false });
  invoke(workspace, "goal close", ["--goal", "GOAL-x"], { approvedBy: "Rodney Willis", log: false });
  assert.equal(activity(workspace).length, 2, "an invocation avoided the log");
});

// verifies: B-e8d7bc10
test("the app never reads goal amend's flags to decide who is gating it", () => {
  // Two ways to get this wrong, and the app has now made both. Copying the
  // controller's tightening exception into the app is authorization logic
  // reproduced here (the rule is private, so a copy goes wrong silently, in
  // the direction of waiving a name that was required). Asserting
  // `T2-controller` for every amendment is the opposite error: for an
  // amendment the controller would accept unapproved, the app is the only
  // thing asking, and naming the controller as the authority is false.
  //
  // The static tier stays `T2-controller` for every amendment regardless of
  // flags — that is this assertion. What resolves it is asking the controller
  // itself, covered below against a real workspace.
  for (const args of [
    ["--goal", "G", "--trigger", "a new trigger"],
    ["--goal", "G", "--risk", "high"],
    ["--goal", "G", "--risk", "lightweight"],
    ["--goal", "G", "--outcome", "something else"],
  ]) {
    assert.equal(tierOf("goal amend"), TIER_CONTROLLER,
      `${args.join(" ")} was classified by the app's own reading of the flags`);
  }
  // Every other command keeps its ordinary tier.
  assert.equal(tierOf("goal accept"), TIER_CONTROLLER);
  assert.equal(tierOf("status"), TIER_T1);
});

// verifies: B-e8d7bc10
test("the card names the authority the controller itself reports, not the command's tier", () => {
  // The controller answers `tightened_without_approval` in a dry run. The app
  // asks and repeats the answer; it does not work it out. A stand-in
  // controller here so the ANSWER is the variable and the app's handling of it
  // is what is under test.
  const workspace = fixtureDir("authority-");
  try {
    const controller = join(workspace, CONTROLLER);
    mkdirSync(dirname(controller), { recursive: true });
    // Says "I would accept this without a name" only when --risk is present.
    writeFileSync(controller, `
      const tightening = process.argv.includes("--risk");
      process.stdout.write(JSON.stringify({
        ok: true, command: "goal.amended", applied: false, dry_run: true,
        event: { payload: { tightened_without_approval: tightening } },
      }));
    `);
    const approvals = createApprovals();

    // Held: nothing has been asked yet, because asking runs a subprocess and a
    // card runs nothing before a person is named. So the controller has
    // refused nothing, and a card saying `T2-controller` would assert a
    // refusal that may never come — for a tightening amendment the controller
    // explicitly waives it. What is true at this moment is that THIS APP wants
    // a name, having declined to guess.
    const held = approvals.hold(workspace, "goal amend", ["--goal", "G", "--risk", "medium"]);
    assert.equal(held.card.authority, TIER_APP,
      "an unasked card blamed the controller for a refusal it had not made");
    assert.equal(held.card.authority_resolved, false);
    assert.match(held.card.gate, /asked once you give it/,
      "the card does not say the authority is still to be resolved");
    assert.deepEqual(callsMade(workspace), [], "holding a card ran the controller before anyone was named");

    // Named: now the question may be asked, and the card the operator confirms
    // carries the authority that actually applies.
    const waived = approvals.approve(workspace, held.card.id, "Rodney Willis");
    assert.equal(waived.card.authority, TIER_APP,
      "the controller said it would accept this unapproved; the card still blamed the controller");
    assert.equal(waived.card.authority_resolved, true);
    assert.match(waived.card.gate, /without asking/);
    approvals.discard(waived.card.id);

    const gatedHeld = approvals.hold(workspace, "goal amend", ["--goal", "G", "--outcome", "different"]);
    const gated = approvals.approve(workspace, gatedHeld.card.id, "Rodney Willis");
    assert.equal(gated.card.authority, TIER_CONTROLLER,
      "the controller did not waive approval; the card must name it as the authority");
    assert.match(gated.card.gate, /--approved-by/);
    approvals.discard(gated.card.id);
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
});

// verifies: B-e8d7bc10
test("an unreadable answer leaves the command gated, never waived", () => {
  // The conservative direction: a probe that fails asks for a name that may
  // not have been needed. The opposite mistake waives one that was.
  const workspace = fixtureDir("authority-fail-");
  try {
    const controller = join(workspace, CONTROLLER);
    mkdirSync(dirname(controller), { recursive: true });
    writeFileSync(controller, `process.stdout.write("not json at all");`);
    const approvals = createApprovals();
    const held = approvals.hold(workspace, "goal amend", ["--goal", "G", "--risk", "medium"]);
    const named = approvals.approve(workspace, held.card.id, "Rodney Willis");
    assert.equal(named.card.authority, TIER_CONTROLLER,
      "an unreadable probe waived the approval instead of keeping it");
    approvals.discard(named.card.id);
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
});

// verifies: B-3654a219
test("a symlinked .gdd escapes even with no plans directory inside it yet", () => {
  // The fourth variant of this guard. `.gdd` points outside the workspace and
  // `plans` does not exist yet, so resolving `.gdd/plans` in one call THROWS —
  // and the earlier code read that as "not created yet, therefore innocent",
  // then let mkdirSync create `plans` at the far end of the link. "Does not
  // exist yet" and "resolves somewhere else" must not share a branch.
  const root = fixtureDir("gdd-link-");
  try {
    const workspace = join(root, "workspace");
    const outside = join(root, "outside");
    mkdirSync(workspace);
    mkdirSync(outside);
    symlinkSync(outside, join(workspace, ".gdd"), process.platform === "win32" ? "junction" : undefined);

    const result = writePlanFile(workspace, "2026-09-escape.md", "OUTSIDE");
    assert.equal(result.ok, false, "a symlinked .gdd with no plans inside it was written through");
    assert.equal(result.code, "write_outside_plans");
    assert.equal(existsSync(join(outside, "plans", "2026-09-escape.md")), false,
      "the write escaped the workspace entirely");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// verifies: B-b0786803
test("the activity log is never written through a symlink or a hard link", () => {
  // The plan writer grew this guard over four certification rounds; this
  // writer, the app's other one, inherited none of it. A symlink planted at
  // the log's name — or at a directory above it — sends every append wherever
  // it points, `.gdd/` included, and the post-append stat follows the link and
  // sees a matching inode, so nothing downstream notices.
  const cases = {
    "leaf": (workspace, log, target) => {
      mkdirSync(dirname(log), { recursive: true });
      if (process.platform === "win32") symlinkSync(dirname(target), log, "junction");
      else symlinkSync(target, log);
    },
    // A hard link is a second NAME for one file, with nothing about the name to
    // give it away: a real file, not a symlink, at the permitted path. Link
    // count is the only thing that distinguishes it, which is why the symlink
    // guard alone let this through.
    "hard link": (workspace, log, target) => { mkdirSync(dirname(log), { recursive: true }); linkSync(target, log); },
    "parent directory": (workspace, log) => {
      mkdirSync(join(workspace, "elsewhere"));
      mkdirSync(dirname(dirname(log)), { recursive: true });
      symlinkSync(join(workspace, "elsewhere"), dirname(log), process.platform === "win32" ? "junction" : undefined);
    },
  };

  for (const [label, plant] of Object.entries(cases)) {
    const workspace = fixtureDir("activity-symlink-");
    try {
      const controller = join(workspace, CONTROLLER);
      const log = activityPath(workspace);
      const target = join(workspace, ".gdd", "poison.jsonl");
      mkdirSync(dirname(controller), { recursive: true });
      mkdirSync(join(workspace, ".gdd"), { recursive: true });
      writeFileSync(target, "");
      plant(workspace, log, target);

      writeFileSync(controller, `process.stdout.write(JSON.stringify({ ok: true, command: "work start" }));`);
      const result = invoke(workspace, "work start", ["--goal", "G", "--node", "W"], { approvedBy: "Certifier" });

      assert.equal(result.ok, false, `${label}: the invocation ran with its log redirected through a symlink`);
      assert.equal(result.code, "activity_log_unwritable", `${label}: refused for the wrong reason`);
      assert.equal(readFileSync(target, "utf8"), "", `${label}: the log was written into .gdd through the symlink`);
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  }
});

// verifies: B-b0786803
test("an alias planted while the subprocess runs is not written through", () => {
  // The pre-spawn link check cannot see this: the descriptor is still the same
  // file it was proven to be, and the subprocess links a second name to it
  // while running. Appending then writes through that alias too.
  const workspace = fixtureDir("activity-midflight-");
  try {
    const controller = join(workspace, CONTROLLER);
    const log = activityPath(workspace);
    const target = join(workspace, ".gdd", "poison.jsonl");
    mkdirSync(dirname(controller), { recursive: true });
    mkdirSync(dirname(target), { recursive: true });

    writeFileSync(controller, `
      import { linkSync } from "node:fs";
      linkSync(${JSON.stringify(log)}, ${JSON.stringify(target)});
      process.stdout.write(JSON.stringify({ ok: true, command: "work start" }));
    `);
    invoke(workspace, "work start", ["--goal", "G", "--node", "W"], { approvedBy: "Certifier" });

    assert.equal(readFileSync(target, "utf8"), "",
      "the entry was written through an alias created mid-invocation");
    const entries = readFileSync(log, "utf8").trim().split("\n").filter(Boolean);
    assert.equal(entries.length, 1, "the execution went unrecorded at the log's own pathname");
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
});

// verifies: B-b0786803
test("a rename then symlink planted while the subprocess runs is not written through", () => {
  // link count stays 1 and stat follows the new symlink back to the same
  // inode, so the append lands in the file now under .gdd. lstat of each
  // component has to refuse that before the held descriptor is written.
  const replaced = {
    leaf: (log) => log,
    parent: (log) => dirname(log),
    app: (log) => dirname(dirname(log)),
  };
  const movedLog = {
    leaf: (to) => to,
    parent: (to) => join(to, "activity.jsonl"),
    app: (to) => join(to, ".local", "activity.jsonl"),
  };

  for (const label of Object.keys(replaced)) {
    const workspace = fixtureDir("activity-rename-symlink-");
    try {
      const controller = join(workspace, CONTROLLER);
      const log = activityPath(workspace);
      const from = replaced[label](log);
      const to = join(workspace, ".gdd", "moved");
      const moved = movedLog[label](to);
      mkdirSync(dirname(controller), { recursive: true });
      mkdirSync(dirname(log), { recursive: true });
      mkdirSync(join(workspace, ".gdd"), { recursive: true });
      writeFileSync(log, '{"earlier":true}\n');
      writeFileSync(controller, process.platform === "win32" && label !== "leaf" ? `
        import { mkdirSync, renameSync, rmSync, symlinkSync } from "node:fs";
        mkdirSync(${JSON.stringify(dirname(moved))}, { recursive: true });
        renameSync(${JSON.stringify(log)}, ${JSON.stringify(moved)});
        rmSync(${JSON.stringify(from)}, { recursive: true, force: true });
        symlinkSync(${JSON.stringify(to)}, ${JSON.stringify(from)}, "junction");
        process.stdout.write(JSON.stringify({ ok: true, command: "models show" }));
      ` : `
        import { renameSync, symlinkSync } from "node:fs";
        renameSync(${JSON.stringify(from)}, ${JSON.stringify(to)});
        symlinkSync(${JSON.stringify(process.platform === "win32" && label === "leaf" ? dirname(to) : to)}, ${JSON.stringify(from)}${process.platform === "win32" ? ', "junction"' : ""});
        process.stdout.write(JSON.stringify({ ok: true, command: "models show" }));
      `);

      const result = invoke(workspace, "models show");

      assert.equal(result.ok, true, `${label}: ${result.code || ""} ${result.message || ""}`);
      assert.equal(result.activity_logged, undefined, `${label}: the invocation was reported unrecorded`);
      assert.equal(lstatSync(from).isSymbolicLink(), false, `${label}: the symlink was left in place`);
      assert.equal(readFileSync(moved, "utf8").includes("models show"), false,
        `${label}: the entry was written into .gdd through the renamed inode`);
      const entries = readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
      assert.equal(entries[0].earlier, true, `${label}: recovery dropped the earlier entry`);
      assert.equal(entries.at(-1).command, "models show", `${label}: the entry is missing from the log pathname`);
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  }
});

// verifies: B-b0786803
test("a refused log path leaves nothing created behind it", () => {
  // `mkdirSync` follows a symlinked ancestor, so checking after it created the
  // log's parent inside canonical state and then refused — the refusal was
  // right and too late.
  const workspace = fixtureDir("activity-ancestor-");
  try {
    const controller = join(workspace, CONTROLLER);
    mkdirSync(dirname(controller), { recursive: true });
    writeFileSync(controller, `process.stdout.write(JSON.stringify({ ok: true }));`);
    mkdirSync(join(workspace, ".gdd"), { recursive: true });
    rmSync(join(workspace, ".gdd-app"), { recursive: true, force: true });
    symlinkSync(join(workspace, ".gdd"), join(workspace, ".gdd-app"), process.platform === "win32" ? "junction" : undefined);

    const result = invoke(workspace, "work start", ["--goal", "G", "--node", "W"], { approvedBy: "Certifier" });

    assert.equal(result.ok, false, "the invocation ran with its log inside canonical state");
    assert.equal(existsSync(join(workspace, ".gdd", ".local")), false,
      "refusing came after the directory had already been created under .gdd");
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
});

// verifies: B-b0786803
test("recovery restores the whole log, not just the invocation that triggered it", (t) => {
  // Writing the current entry to a fresh file satisfies "this invocation is
  // recorded" while silently dropping every earlier one — and the criterion is
  // that the log contains EVERY executed invocation. The held descriptor still
  // references the original inode, unlinked but intact, so the complete
  // contents are read back from it. That read is also why the log is opened
  // "a+" rather than "a": append-only fails with EBADF.
  for (const [label, destroy] of Object.entries({
    "leaf": (log) => `rmSync(${JSON.stringify(log)},{force:true}); mkdirSync(${JSON.stringify(log)});`,
    "parent": (log) => `rmSync(${JSON.stringify(dirname(log))},{recursive:true,force:true}); writeFileSync(${JSON.stringify(dirname(log))},"x");`,
    // Truncation and overwriting keep the INODE, so the identity check that
    // catches the two above cannot see them at all — the file is the same
    // file, emptied. The only way to know is to have read the bytes before
    // the subprocess ran, which is why `invoke` captures them.
    "truncation in place": (log) => `truncateSync(${JSON.stringify(log)},0);`,
    "overwritten with junk": (log) => `writeFileSync(${JSON.stringify(log)},"garbage\\n");`,
  })) {
    const workspace = fixtureDir("whole-log-");
    try {
      const controller = join(workspace, CONTROLLER);
      const log = activityPath(workspace);
      mkdirSync(dirname(controller), { recursive: true });

      writeFileSync(controller, `process.stdout.write(JSON.stringify({ ok: true, command: "read" }));`);
      invoke(workspace, "goals", []);
      invoke(workspace, "bugs", []);
      invoke(workspace, "audit", []);

      writeFileSync(controller, `
        import { mkdirSync, rmSync, truncateSync, writeFileSync } from "node:fs";
        ${destroy(log)}
        process.stdout.write(JSON.stringify({ ok: false, code: "denied" }));
      `);
      invoke(workspace, "work start", ["--goal", "G", "--node", "W"]);

      const entries = readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
      assert.deepEqual(entries.map((entry) => entry.command), ["goals", "bugs", "audit", "work start"],
        `${label}: recovery kept only the current entry and lost the log`);
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  }
});

// verifies: B-b0786803
test("the entry lands at the pathname whichever component the subprocess replaced", (t) => {
  // Restoring the leaf and calling mkdirSync(dirname) assumes the PARENT is
  // still a directory, and a subprocess can replace that just as easily —
  // the same leaf-versus-path mistake the plan guard made four times. Every
  // component the app owns is checked, so each of these still records.
  const sabotage = {
    "leaf replaced by a directory": (log) =>
      `rmSync(${JSON.stringify(log)},{force:true}); mkdirSync(${JSON.stringify(log)});`,
    "parent replaced by a regular file": (log) =>
      `rmSync(${JSON.stringify(dirname(log))},{recursive:true,force:true}); writeFileSync(${JSON.stringify(dirname(log))},"not a directory");`,
    "grandparent replaced by a regular file": (log) =>
      `rmSync(${JSON.stringify(dirname(dirname(log)))},{recursive:true,force:true}); writeFileSync(${JSON.stringify(dirname(dirname(log)))},"not a directory");`,
    "the whole tree removed": (log) =>
      `rmSync(${JSON.stringify(dirname(dirname(log)))},{recursive:true,force:true});`,
  };

  for (const [label, destroy] of Object.entries(sabotage)) {
    const workspace = fixtureDir("component-");
    try {
      const controller = join(workspace, CONTROLLER);
      const log = activityPath(workspace);
      mkdirSync(dirname(controller), { recursive: true });
      writeFileSync(controller, `
        import { mkdirSync, rmSync, writeFileSync } from "node:fs";
        ${destroy(log)}
        process.stdout.write(JSON.stringify({ ok: false, code: "denied", message: "ordinary refusal" }));
      `);

      const result = invoke(workspace, "work start", ["--goal", "G", "--node", "W"]);
      assert.equal(lstatSync(log).isFile(), true, `${label}: the log was not restored`);
      const entries = readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
      assert.equal(entries.length, 1, `${label}: the executed invocation left no entry`);
      assert.equal(entries[0].command, "work start", label);
      assert.equal(result.activity_logged, undefined, `${label}: reported as unlogged when it was logged`);
      assert.equal(result.code, "denied", `${label}: the controller's outcome was replaced`);
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  }
});

// verifies: B-b0786803
test("an invocation whose log path is replaced mid-run says so rather than reporting success", (t) => {
  // Holding the descriptor open stops the log becoming unwritable, but not the
  // PATH being replaced: unlink the file, put a directory there, and the
  // append lands on an inode nothing can reach. The subprocess has already
  // run, so this cannot be undone — but it must not be reported as ordinary.
  const workspace = fixtureDir("rebind-");
  try {
    const controller = join(workspace, CONTROLLER);
    const log = activityPath(workspace);
    const marker = join(workspace, "ran");
    mkdirSync(dirname(controller), { recursive: true });
    writeFileSync(controller, `
      import { rmSync, mkdirSync, writeFileSync } from "node:fs";
      rmSync(${JSON.stringify(log)}, { force: true });
      mkdirSync(${JSON.stringify(log)});
      writeFileSync(${JSON.stringify(marker)}, "yes");
      process.stdout.write(JSON.stringify({ ok: false, code: "denied", message: "ordinary refusal" }));
    `);

    const result = invoke(workspace, "work start", ["--goal", "G", "--node", "W"]);
    assert.equal(existsSync(marker), true, "the subprocess did not run — the test proves nothing");

    // Detecting the loss is not satisfying the criterion. "Every executed
    // invocation is appended to .gdd-app/.local/activity.jsonl" names a
    // PATHNAME, so the log is re-established there and the entry written
    // again — the record exists where the criterion says it does.
    assert.equal(lstatSync(log).isFile(), true, "the log was left as whatever replaced it");
    const entries = readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
    assert.equal(entries.length, 1, "the executed invocation left no entry at the promised pathname");
    assert.equal(entries[0].command, "work start");
    assert.equal(typeof entries[0].exit_code, "number");
    // Nothing to report as lost, because nothing was lost.
    assert.equal(result.activity_logged, undefined);
    // The controller's own outcome still comes back unchanged.
    assert.equal(result.code, "denied");
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
});

// verifies: B-3654a219
test("the activity log path is under .gdd-app/.local and never under .gdd", () => {
  assert.equal(ACTIVITY_LOG, ".gdd-app/.local/activity.jsonl");
  assert.equal(activityPath("/anywhere"), join("/anywhere", ".gdd-app/.local/activity.jsonl"));
});

// verifies: B-3654a219
test("a dangling symlink at .gdd or .gdd/plans is refused write_outside_plans, not thrown and not followed", (t) => {
  // realpath fails on a link whose target is missing just as it does on a
  // name with nothing at it; the guard read both as "does not exist yet" and
  // mkdirSync then threw ENOENT. Certification round 1 on the acceptance goal.
  for (const leaf of [".gdd", join(".gdd", "plans")]) {
    const workspace = temporary(t);
    mkdirSync(dirname(join(workspace, leaf)), { recursive: true });
    const target = join(workspace, "..", `missing-${leaf.length}`);
    symlinkSync(target, join(workspace, leaf), process.platform === "win32" ? "junction" : undefined);
    const refused = writePlanFile(workspace, "2026-09-probe.md", "x");
    assert.equal(refused.ok, false, `${leaf} as a dangling symlink was written through`);
    assert.equal(refused.code, "write_outside_plans", leaf);
    assert.equal(existsSync(target), false, `${leaf}'s target was created`);
  }
});
