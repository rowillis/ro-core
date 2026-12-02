// Process designer: Rodney Willis
// `gdd run recover` in an adopter-style checkout, where .gdd/runs is visible to
// Git: an interrupted worker's logs reach the archive byte for byte, the
// interruption is recorded once, and nothing is finished, sealed or credited.
import { fixtureDir } from "./fixture-temp.mjs";
import { populateToolBin, withPath } from "./fakegit-fixture.mjs";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync, appendFileSync, readdirSync } from "node:fs";
import { basename, delimiter, dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const canonPath = (p) => (typeof realpathSync.native === "function" ? realpathSync.native(p) : realpathSync(p));

function testSymlink(target, linkPath, isDir = false) {
  if (process.platform === "win32") {
    const dirTarget = isDir ? target : fixtureDir("gdd-run-recovery-link-");
    symlinkSync(dirTarget, linkPath, "junction");
  } else {
    symlinkSync(target, linkPath);
  }
}

import { repoKind } from "../lib/bundle.mjs";
import { applyRunRecovery, currentWorkerStart, inspectRunRecovery } from "../lib/run-recovery.mjs";
import { repositoryRevision } from "../lib/testruns.mjs";

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));
const NOW = "2026-10-02T12:00:00Z";
const DIR_STAMP = "20261002T115958Z";
const LOG_BYTES = Buffer.from([0x00, 0xff, 0xfe, 0x0a, 0x0d, 0x0a, 0x80, 0x41]);
const RUNG = { provider: "codex", model: "m", reasoning: "low" };

function git(root, ...args) {
  const result = spawnSync("git", ["-C", root, "-c", "user.email=t@t", "-c", "user.name=t", ...args], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

/** The test runner's own variable would make a goal test run refuse. */
function fixtureEnv(f, extra = {}) {
  const env = { ...process.env, GDD_GATES_RUNNING: "1", HOME: f.home, ...extra };
  delete env.NODE_TEST_CONTEXT;
  return env;
}

/** The controller, with nothing arranging a session for it. */
function gdd(f, args, { now = NOW } = {}) {
  const result = spawnSync(process.execPath, [controller, "--workspace", f.root, "--actor", "agent", ...(now ? ["--now", now] : []), "--json", ...args], { encoding: "utf8", env: fixtureEnv(f) });
  try { return JSON.parse(result.stdout); } catch { return { ok: false, code: "unparsed", raw: result.stdout, stderr: result.stderr }; }
}

function ok(result) {
  assert.equal(result.ok, true, JSON.stringify(result));
  return result;
}

/** An adopter-style repository: one committed goal, and no ignore rule over .gdd/runs. */
function fixture() {
  const root = fixtureDir("gdd-run-recovery-");
  const home = join(root, ".fixture-home");
  mkdirSync(home);
  const f = { root, home };
  git(root, "init", "-q");
  writeFileSync(join(root, ".git", "info", "exclude"), ".fixture-home/\n.gdd/sessions/SESSION-*/session.json\n.gdd/.sessions.lock\n");
  git(root, "commit", "-q", "--allow-empty", "-m", "base");
  ok(gdd(f, ["init"]));
  const defect = ok(gdd(f, ["behavior", "capture", "--statement", "The probe prints nothing.", "--applies-to", "src/probe.mjs", "--defect", "it should print the time"]));
  const goal = ok(gdd(f, ["goal", "start", "--title", "Probe recovery", "--outcome", "the probe prints the time", "--success", "the time is printed", "--slug", "probe", "--input-form", "none|fixture exercises recovery only", "--from-defect", defect.behavior_id]));
  f.goalId = goal.goal_id;
  f.work = ok(gdd(f, ["work", "add", "--goal", f.goalId, "--title", "print the time", "--capability", "implement"])).event.payload.node_id;
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "goal");
  return f;
}

const eventsPath = (f) => join(f.root, ".gdd", "goals", f.goalId, "events.jsonl");
const readEvents = (f) => readFileSync(eventsPath(f), "utf8").trim().split("\n").map(JSON.parse);

/** One line as an older controller wrote it: run.started carried no directory or child identity. */
function appendEvent(f, type, payload, timestamp = NOW) {
  const events = readEvents(f);
  const id = `EVT-${String(Number(events.at(-1).id.slice(4)) + 1).padStart(6, "0")}`;
  appendFileSync(eventsPath(f), `${JSON.stringify({ schema_version: "1.0", id, goal_id: f.goalId, type, timestamp, actor: "controller", operation_id: `fixture-${id}`, payload })}\n`);
  return id;
}

function runDirectory(f, name, files = { "brief.md": "the brief\n", "1-codex.stdout": LOG_BYTES, "1-codex.stderr": "stderr\n" }) {
  const relative = `.gdd/runs/${f.goalId}/${name}`;
  const dir = join(f.root, relative);
  mkdirSync(dir, { recursive: true });
  for (const [path, bytes] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), bytes);
  }
  return relative;
}

/** A worker interrupted under an older controller, with no surviving session action. */
function interrupted(f, { name = `${DIR_STAMP}-coder`, role = "coder", files } = {}) {
  const startEvent = appendEvent(f, "run.started", { role, node: f.work, rung: RUNG, round: 1 });
  return { startEvent, runDir: runDirectory(f, name, files) };
}

function recoverArgs(f, run, ...rest) {
  return ["run", "recover", "--goal", f.goalId, "--start-event", run.startEvent, "--run-dir", run.runDir, ...rest];
}

function refused(f, run, code, ...rest) {
  const before = { events: readFileSync(eventsPath(f), "utf8"), status: git(f.root, "status", "--porcelain=v1", "--untracked-files=all") };
  const result = gdd(f, recoverArgs(f, run, ...(rest.length ? rest : ["--approved-by", "Ada"])));
  assert.equal(result.ok, false, JSON.stringify(result));
  assert.equal(result.code, code, JSON.stringify(result));
  assert.equal(readFileSync(eventsPath(f), "utf8"), before.events, "a refusal records nothing");
  assert.equal(git(f.root, "status", "--porcelain=v1", "--untracked-files=all"), before.status, "a refusal hides and leaves nothing");
  return result;
}

const archiveOf = (f, run) => join(f.root, ".git", "gdd", "recovered-runs", f.goalId, run.startEvent);

function loaded(f, run) {
  return { workspace: f.root, goal: JSON.parse(readFileSync(join(f.root, ".gdd", "goals", f.goalId, "goal.json"), "utf8")), events: readEvents(f), startEventId: run.startEvent, runDir: run.runDir, sessions: [] };
}

// verifies: B-e4318adc
test("run recover accepts an ACP rung JSON sidecar (<n>-gemini.stdout.acp.json) alongside stdout/stderr", () => {
  const f = fixture();
  const sidecar = JSON.stringify({ protocol: "acp", provider: "gemini", sessionId: "sess-rec-1", model: "gemini-4-neon", stopReason: "end_turn" });
  const files = { "brief.md": "the brief\n", "1-gemini.stdout": "partial\n", "1-gemini.stderr": "diag\n", "1-gemini.stdout.acp.json": sidecar };
  const startEvent = appendEvent(f, "run.started", { role: "coder", node: f.work, rung: { provider: "gemini", model: "gemini-4-neon-high", reasoning: "high" }, round: 1 });
  const run = { startEvent, runDir: runDirectory(f, `${DIR_STAMP}-coder`, files) };
  const preview = ok(gdd(f, recoverArgs(f, run, "--dry-run")));
  assert.equal(preview.applied, false);
  const recovered = ok(gdd(f, recoverArgs(f, run, "--approved-by", "Ada")));
  assert.equal(recovered.applied, true);
  assert.equal(readFileSync(join(archiveOf(f, run), "output", "1-gemini.stdout.acp.json"), "utf8"), sidecar);
});

// verifies: B-e4318adc
test("a legacy interrupted run in an adopter-style checkout keeps its bytes, records the interruption and leaves the checkout clean", () => {
  const f = fixture();
  const files = { "brief.md": "the brief\n", "1-codex.stdout": LOG_BYTES, "1-codex.stderr": "stderr\n", "1-codex.stdout.sessions/a/b.jsonl": "{}\n", "1-codex.stdout.sessions/usage.json": "{}\n" };
  const run = interrupted(f, { files });
  assert.equal(spawnSync("git", ["-C", f.root, "check-ignore", run.runDir]).status, 1, "the fixture must leave .gdd/runs visible to Git");
  assert.equal(repositoryRevision(f.root, true).dirty, true, "the interrupted output is what makes the checkout dirty");

  const eventsBefore = readFileSync(eventsPath(f), "utf8");
  const preview = ok(gdd(f, recoverArgs(f, run, "--dry-run")));
  assert.equal(preview.applied, false);
  assert.equal(preview.route, "legacy");
  assert.match(preview.attestation, /<person> attests/);
  assert.equal(readFileSync(eventsPath(f), "utf8"), eventsBefore, "preview records nothing");
  assert.equal(existsSync(join(f.root, ".git", "gdd", "recovered-runs")), false, "preview archives nothing");
  assert.equal(existsSync(join(f.root, run.runDir)), true, "preview moves nothing");

  const recovered = ok(gdd(f, recoverArgs(f, run, "--approved-by", "Ada")));
  assert.equal(recovered.applied, true);
  assert.equal(existsSync(join(f.root, run.runDir)), false);
  for (const [path, bytes] of Object.entries(files)) {
    assert.deepEqual(readFileSync(join(archiveOf(f, run), "output", path)), Buffer.from(bytes), path);
  }
  assert.deepEqual(JSON.parse(readFileSync(join(archiveOf(f, run), "manifest.json"), "utf8")).files.map((file) => file.path).sort(), Object.keys(files).sort());

  const events = readEvents(f);
  const records = events.filter((event) => event.type === "run.recovered");
  assert.equal(records.length, 1);
  assert.equal(records[0].payload.start_event_id, run.startEvent);
  assert.equal(records[0].payload.disposition, "interrupted");
  assert.match(records[0].payload.attestation, /Ada attests .* all of its worker processes are stopped/);
  assert.equal(records[0].payload.archive.manifest, `gdd/recovered-runs/${f.goalId}/${run.startEvent}/manifest.json`);
  assert.equal(events.some((event) => ["run.finished", "evidence.recorded"].includes(event.type)), false, "recovery finishes nothing and credits nothing");
  assert.equal(existsSync(join(f.root, ".git", "gdd", "certification-records.json")), false, "recovery seals nothing");
  assert.equal(repositoryRevision(f.root, true).dirty, false, "fresh verification finds a clean checkout");

  const replay = ok(gdd(f, recoverArgs(f, run, "--approved-by", "Ada")));
  assert.equal(replay.applied, false);
  assert.equal(replay.replayed, true);
  assert.equal(readEvents(f).filter((event) => event.type === "run.recovered").length, 1);
  assert.equal(repoKind(f.root).kind, "adopter");
});

// verifies: B-e4318adc
test("a fresh goal test run reports a clean checkout after recovery", () => {
  const f = fixture();
  writeFileSync(join(f.root, "probe.test.mjs"), 'import test from "node:test";\ntest("passes", () => {});\n');
  ok(gdd(f, ["test", "configure", "--pattern", "*.test.mjs", "--command", "node --test --test-reporter=tap {files}", "--results", "tap", "--approved-by", "Fixture"]));
  ok(gdd(f, ["test", "registry", "init", "--goal", f.goalId, "--test", "probe.test.mjs::passes"]));
  git(f.root, "add", "-A");
  git(f.root, "commit", "-q", "-m", "tests");
  const run = interrupted(f);
  ok(gdd(f, recoverArgs(f, run, "--approved-by", "Ada")));
  const fresh = ok(gdd(f, ["test", "run", "--goal", f.goalId]));
  assert.equal(fresh.dirty, false, JSON.stringify(fresh));
});

// verifies: B-e4318adc
test("a valid numeric suffix is accepted, and another interrupted run still keeps the checkout dirty", () => {
  const f = fixture();
  const first = interrupted(f, { name: `${DIR_STAMP}-coder-2` });
  const later = { startEvent: appendEvent(f, "run.started", { role: "coder", node: f.work, rung: RUNG, round: 1 }, "2026-10-02T12:10:00Z"), runDir: runDirectory(f, "20261002T120958Z-coder") };
  ok(gdd(f, recoverArgs(f, first, "--approved-by", "Ada"), { now: "2026-10-02T12:11:00Z" }));
  assert.equal(repositoryRevision(f.root, true).dirty, true, "the other interrupted directory is not hidden");
  ok(gdd(f, recoverArgs(f, later, "--approved-by", "Ada"), { now: "2026-10-02T12:11:01Z" }));
  assert.equal(repositoryRevision(f.root, true).dirty, false);
});

// verifies: B-e4318adc
test("apply needs a named person, and a blocked goal may be recovered while a paused one refuses", () => {
  const f = fixture();
  const run = interrupted(f);
  refused(f, run, "human_authorization_required", "--approved-by", " ");
  ok(gdd(f, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--goal", f.goalId, "--classification", "defect", "--summary", "a block", "--subject", f.work]));
  assert.equal(JSON.parse(readFileSync(join(f.root, ".gdd", "goals", f.goalId, "goal.json"), "utf8")).status, "blocked");
  ok(gdd(f, recoverArgs(f, run, "--dry-run")));

  const paused = fixture();
  const pausedRun = interrupted(paused);
  ok(gdd(paused, ["goal", "pause", "--goal", paused.goalId, "--reason", "fixture"]));
  refused(paused, pausedRun, "run_recovery_goal_status");
});

// verifies: B-e4318adc
test("foreign, malformed and unmatched input refuses without moving anything", () => {
  const f = fixture();
  const run = interrupted(f);
  for (const [runDir, code] of [
    ["src/probe", "run_recovery_invalid_path"],
    [`.gdd/runs/${f.goalId}/../other/${DIR_STAMP}-coder`, "run_recovery_invalid_path"],
    [`${f.root}/${run.runDir}`, "run_recovery_invalid_path"],
    [`.gdd/runs/${f.goalId}/${DIR_STAMP}-coder-1`, "run_recovery_invalid_path"],
    [`.gdd/runs/${f.goalId}/20261399T115958Z-coder`, "run_recovery_invalid_path"],
    [`.gdd/runs/${f.goalId}/proposal-1`, "run_recovery_invalid_path"],
    [`.gdd/runs/plans/p/${DIR_STAMP}-advisor`, "run_recovery_invalid_path"],
    [`.gdd/runs/GOAL-2026-01-another/${DIR_STAMP}-coder`, "run_recovery_foreign_path"],
    [`.gdd/runs/${f.goalId}/20261002T115900Z-coder`, "run_recovery_missing_output"],
  ]) refused(f, { ...run, runDir }, code);
  refused(f, { ...run, startEvent: "EVT-999999" }, "run_recovery_unknown_start");
  refused(f, { ...run, startEvent: "not-an-event" }, "invalid_value");
  refused(f, { ...run, startEvent: readEvents(f)[0].id }, "run_recovery_unknown_start");

  const early = fixture();
  refused(early, interrupted(early, { name: "20261002T115950Z-coder" }), "run_recovery_no_match");
  const after = fixture();
  refused(after, interrupted(after, { name: "20261002T120001Z-coder" }), "run_recovery_no_match");
  const otherRole = fixture();
  refused(otherRole, interrupted(otherRole, { name: `${DIR_STAMP}-planner` }), "run_recovery_no_match");
});

// verifies: B-e4318adc
test("ambiguous matches refuse in both directions", () => {
  const twoDirectories = fixture();
  const run = interrupted(twoDirectories);
  runDirectory(twoDirectories, `${DIR_STAMP}-coder-2`);
  const refusal = refused(twoDirectories, run, "run_recovery_ambiguous");
  assert.equal(refusal.details.other_directories.length, 1, JSON.stringify(refusal));

  const twoStarts = fixture();
  const second = interrupted(twoStarts);
  appendEvent(twoStarts, "run.started", { role: "coder", node: twoStarts.work, rung: RUNG, round: 2 }, "2026-10-02T12:00:01Z");
  assert.equal(refused(twoStarts, second, "run_recovery_ambiguous").details.other_starts.length, 1);
});

// verifies: B-e4318adc
test("a finished run refuses, by its start event, by an older record's role and node, and by its recorded output", () => {
  const byStart = fixture();
  const a = interrupted(byStart);
  appendEvent(byStart, "run.finished", { role: "coder", node: byStart.work, start_event_id: a.startEvent, round: 1, rung: RUNG, status: "failed", duration_ms: 1, tokens: null, output: null, tried: [] });
  refused(byStart, a, "run_recovery_finished");

  const older = fixture();
  const b = interrupted(older);
  appendEvent(older, "run.finished", { role: "coder", node: older.work, rung: RUNG, status: "failed", duration_ms: 1, tokens: null, output: null, tried: [] });
  refused(older, b, "run_recovery_finished");

  const byOutput = fixture();
  const c = interrupted(byOutput);
  appendEvent(byOutput, "run.finished", { role: "tasker", node: null, start_event_id: "EVT-000001", rung: RUNG, status: "failed", duration_ms: 1, tokens: null, output: { stdout_path: `${c.runDir}/1-codex.stdout`, stderr_path: `${c.runDir}/1-codex.stderr` }, tried: [] });
  refused(byOutput, c, "run_recovery_finished");
});

// verifies: B-e4318adc
test("tracked, staged, symlinked and unexpected output refuses", () => {
  const tracked = fixture();
  const trackedRun = interrupted(tracked);
  git(tracked.root, "add", "-A");
  git(tracked.root, "commit", "-q", "-m", "tracks output");
  refused(tracked, trackedRun, "run_recovery_tracked_output");

  const staged = fixture();
  const stagedRun = interrupted(staged);
  git(staged.root, "add", "--", stagedRun.runDir);
  refused(staged, stagedRun, "run_recovery_tracked_output");

  const linked = fixture();
  const linkedRun = interrupted(linked);
  testSymlink("/etc/hosts", join(linked.root, linkedRun.runDir, "1-codex.stderr.link"));
  refused(linked, linkedRun, "run_recovery_unsafe_path");

  const unknown = fixture();
  refused(unknown, interrupted(unknown, { files: { "brief.md": "b", "notes.txt": "n" } }), "run_recovery_unexpected_output");

  const noBrief = fixture();
  refused(noBrief, interrupted(noBrief, { files: { "1-codex.stdout": "o" } }), "run_recovery_unexpected_output");

  const wrongProvider = fixture();
  refused(wrongProvider, interrupted(wrongProvider, { files: { "brief.md": "b", "1-claude.stdout": "o" } }), "run_recovery_unexpected_output");

  const unrecordedRung = fixture();
  refused(unrecordedRung, interrupted(unrecordedRung, { files: { "brief.md": "b", "2-codex.stdout": "o" } }), "run_recovery_unexpected_output");

  const sessionFile = fixture();
  refused(sessionFile, interrupted(sessionFile, { files: { "brief.md": "b", "1-codex.stdout.sessions/secret.txt": "s" } }), "run_recovery_unexpected_output");
});

// verifies: B-e4318adc
test("a symbolic link anywhere above the run directory refuses without following it", () => {
  const f = fixture();
  const elsewhere = fixtureDir("gdd-run-recovery-elsewhere-");
  mkdirSync(join(elsewhere, `${DIR_STAMP}-coder`));
  writeFileSync(join(elsewhere, `${DIR_STAMP}-coder`, "brief.md"), "b");
  mkdirSync(join(f.root, ".gdd", "runs"), { recursive: true });
  testSymlink(elsewhere, join(f.root, ".gdd", "runs", f.goalId), true);
  const run = { startEvent: appendEvent(f, "run.started", { role: "coder", node: f.work, rung: RUNG, round: 1 }), runDir: `.gdd/runs/${f.goalId}/${DIR_STAMP}-coder` };
  refused(f, run, "run_recovery_unsafe_path");
  assert.equal(existsSync(join(elsewhere, `${DIR_STAMP}-coder`, "brief.md")), true);
});

// verifies: B-e4318adc
test("a later rung's logs match only the rung the log recorded at that ordinal", () => {
  const f = fixture();
  const startEvent = appendEvent(f, "run.started", { role: "coder", node: f.work, rung: RUNG, round: 1 });
  appendEvent(f, "run.rung-entered", { role: "coder", node: f.work, start_event_id: startEvent, rung: RUNG, round: 1 });
  appendEvent(f, "run.rung-entered", { role: "coder", node: f.work, start_event_id: startEvent, rung: { provider: "claude", model: "m", reasoning: "low" }, round: 1 });
  const runDir = runDirectory(f, `${DIR_STAMP}-coder`, { "brief.md": "b", "1-codex.stdout": "1", "1-codex.stderr": "", "2-claude.stdout": "2", "2-claude.stderr": "" });
  ok(gdd(f, recoverArgs(f, { startEvent, runDir }, "--approved-by", "Ada")));
});

// verifies: B-e4318adc
test("a change during preparation refuses with the source in place and nothing in flight", () => {
  const f = fixture();
  const run = interrupted(f);
  const candidate = inspectRunRecovery(loaded(f, run));
  assert.throws(() => applyRunRecovery({ workspace: f.root, candidate, approvedBy: "Ada", now: NOW, commit: () => assert.fail("nothing is recorded"),
    onPrepared: () => writeFileSync(join(f.root, run.runDir, "1-codex.stdout"), "still being written") }), { code: "run_recovery_changed" });
  assert.equal(readFileSync(join(f.root, run.runDir, "1-codex.stdout"), "utf8"), "still being written");
  assert.equal(existsSync(join(archiveOf(f, run), "manifest.json")), false);
  assert.equal(existsSync(join(archiveOf(f, run), "output")), false);
});

// verifies: B-e4318adc
test("bytes that change as they move go back, and nothing is recorded", () => {
  const f = fixture();
  const run = interrupted(f);
  const candidate = inspectRunRecovery(loaded(f, run));
  let moves = 0;
  const rename = (from, to) => { moves += 1; renameSync(from, to); if (moves === 1) writeFileSync(join(to, "1-codex.stdout"), "late write"); };
  assert.throws(() => applyRunRecovery({ workspace: f.root, candidate, approvedBy: "Ada", now: NOW, rename, commit: () => assert.fail("nothing is recorded") }), { code: "run_recovery_changed" });
  assert.equal(readFileSync(join(f.root, run.runDir, "1-codex.stdout"), "utf8"), "late write");
  assert.equal(existsSync(join(archiveOf(f, run), "output")), false);
});

// verifies: B-e4318adc
test("a cross-device move refuses with the source intact", () => {
  const f = fixture();
  const run = interrupted(f);
  const candidate = inspectRunRecovery(loaded(f, run));
  const rename = () => { throw Object.assign(new Error("cross-device"), { code: "EXDEV" }); };
  assert.throws(() => applyRunRecovery({ workspace: f.root, candidate, approvedBy: "Ada", now: NOW, rename, commit: () => assert.fail("nothing is recorded") }), { code: "run_recovery_cross_device" });
  assert.deepEqual(readFileSync(join(f.root, run.runDir, "1-codex.stdout")), LOG_BYTES);
  assert.equal(existsSync(join(archiveOf(f, run), "manifest.json")), false);
  ok(gdd(f, recoverArgs(f, run, "--dry-run")));
});

// verifies: B-e4318adc
test("an interruption before the move is finished by rerunning the same command, leaving one archive and one record", () => {
  const f = fixture();
  const run = interrupted(f);
  const crash = new Error("killed after the manifest");
  assert.throws(() => applyRunRecovery({ workspace: f.root, candidate: inspectRunRecovery(loaded(f, run)), approvedBy: "Ada", now: NOW, commit: () => assert.fail("not reached"), onPrepared: () => { throw crash; } }), crash);
  assert.equal(existsSync(join(archiveOf(f, run), "manifest.json")), true);
  assert.equal(existsSync(join(f.root, run.runDir)), true);
  assert.equal(ok(gdd(f, recoverArgs(f, run, "--dry-run"))).state, "prepared");

  writeFileSync(join(f.root, run.runDir, "1-codex.stdout"), "changed after the crash");
  refused(f, run, "run_recovery_changed");
  writeFileSync(join(f.root, run.runDir, "1-codex.stdout"), LOG_BYTES);

  ok(gdd(f, recoverArgs(f, run, "--approved-by", "Ada")));
  assert.deepEqual(readFileSync(join(archiveOf(f, run), "output", "1-codex.stdout")), LOG_BYTES);
  assert.equal(readEvents(f).filter((event) => event.type === "run.recovered").length, 1);
});

// verifies: B-e4318adc
test("an interruption after the move is finished only by the same goal, start and path, leaving one archive and one record", () => {
  const f = fixture();
  const run = interrupted(f);
  const crash = new Error("killed after the move");
  assert.throws(() => applyRunRecovery({ workspace: f.root, candidate: inspectRunRecovery(loaded(f, run)), approvedBy: "Ada", now: NOW, commit: () => { throw crash; } }), crash);
  assert.equal(existsSync(join(f.root, run.runDir)), false);
  assert.equal(readEvents(f).some((event) => event.type === "run.recovered"), false);

  assert.equal(ok(gdd(f, recoverArgs(f, run, "--dry-run"))).state, "moved");
  assert.equal(readEvents(f).some((event) => event.type === "run.recovered"), false, "a preview does not finalize");
  ok(gdd(f, ["work", "start", "--goal", f.goalId, "--node", f.work]));
  assert.equal(readEvents(f).some((event) => event.type === "run.recovered"), false, "another command does not finalize");
  refused(f, { ...run, runDir: `${run.runDir}-2` }, "run_recovery_conflict");

  writeFileSync(join(archiveOf(f, run), "output", "1-codex.stdout"), "tampered");
  refused(f, run, "run_recovery_changed");
  writeFileSync(join(archiveOf(f, run), "output", "1-codex.stdout"), LOG_BYTES);

  ok(gdd(f, recoverArgs(f, run, "--approved-by", "Ada")));
  ok(gdd(f, recoverArgs(f, run, "--approved-by", "Ada")));
  assert.equal(readEvents(f).filter((event) => event.type === "run.recovered").length, 1);
  assert.deepEqual(readdirSync(join(archiveOf(f, run), "output")).sort(), ["1-codex.stderr", "1-codex.stdout", "brief.md"]);
});

// verifies: B-e4318adc
test("a recovered path or start cannot be recovered again under another name, and a reappearing directory refuses", () => {
  const f = fixture();
  const run = interrupted(f);
  ok(gdd(f, recoverArgs(f, run, "--approved-by", "Ada")));
  const otherStart = { startEvent: appendEvent(f, "run.started", { role: "coder", node: f.work, rung: RUNG, round: 1 }), runDir: run.runDir };
  refused(f, otherStart, "run_recovery_conflict");
  refused(f, { ...run, runDir: `${run.runDir}-2` }, "run_recovery_conflict");
  runDirectory(f, `${DIR_STAMP}-coder`);
  refused(f, run, "run_recovery_conflict");
});

// verifies: B-e4318adc
test("an existing destination this operation did not write refuses", () => {
  const f = fixture();
  const run = interrupted(f);
  mkdirSync(join(archiveOf(f, run), "output"), { recursive: true });
  refused(f, run, "run_recovery_conflict");

  const manifest = fixture();
  const manifestRun = interrupted(manifest);
  mkdirSync(archiveOf(manifest, manifestRun), { recursive: true });
  writeFileSync(join(archiveOf(manifest, manifestRun), "manifest.json"), "{ not json");
  refused(manifest, manifestRun, "run_recovery_conflict");
});

// verifies: B-e4318adc
test("a session action that could own the run refuses until a person resumes it; an action that began later does not", () => {
  const f = fixture();
  const run = interrupted(f);
  const owner = { id: "SESSION-a", active_action: { id: "ACTION-1", goal_id: f.goalId, command: "run", role: "coder", subject: f.work, started_at: NOW, owner_pid: 999999 } };
  assert.throws(() => inspectRunRecovery({ ...loaded(f, run), sessions: [owner] }), { code: "run_recovery_active_owner" });
  const later = { id: "SESSION-a", active_action: { ...owner.active_action, started_at: "2026-10-02T12:30:00Z" } };
  assert.equal(inspectRunRecovery({ ...loaded(f, run), sessions: [later] }).state, "ready");
  const otherGoal = { id: "SESSION-a", active_action: { ...owner.active_action, goal_id: "GOAL-2026-01-another" } };
  assert.equal(inspectRunRecovery({ ...loaded(f, run), sessions: [otherGoal] }).state, "ready");
});

// verifies: B-e4318adc
test("a bound run refuses another directory, and refuses while its controller process is alive", () => {
  const f = fixture();
  const run = interrupted(f);
  appendEvent(f, "run.output-bound", { role: "coder", node: f.work, start_event_id: run.startEvent, round: 1, run_dir: run.runDir, owner_pid: 4242, session_id: null, action_id: null });
  assert.throws(() => inspectRunRecovery({ ...loaded(f, run), isAlive: () => true }), { code: "run_recovery_live_worker" });
  const candidate = inspectRunRecovery({ ...loaded(f, run), isAlive: () => false });
  assert.equal(candidate.route, "bound");
  assert.throws(() => inspectRunRecovery({ ...loaded(f, { ...run, runDir: `${run.runDir}-2` }), isAlive: () => false }), { code: "run_recovery_foreign_output" });
  const elsewhere = { startEvent: appendEvent(f, "run.started", { role: "coder", node: f.work, rung: RUNG, round: 1 }), runDir: run.runDir };
  assert.throws(() => inspectRunRecovery({ ...loaded(f, elsewhere), isAlive: () => false }), { code: "run_recovery_foreign_output" });
});

// verifies: B-e4318adc
test("a recovered run is no longer the current worker a proposal names", () => {
  const start = (id) => ({ id, type: "run.started", payload: { role: "coder", node: "WORK-0001" } });
  assert.equal(currentWorkerStart([start("EVT-000001")]).id, "EVT-000001");
  const recovered = { id: "EVT-000002", type: "run.recovered", payload: { start_event_id: "EVT-000001" } };
  assert.equal(currentWorkerStart([start("EVT-000001"), recovered]), undefined);
  const finished = { id: "EVT-000002", type: "run.finished", payload: { role: "coder", node: "WORK-0001" } };
  assert.equal(currentWorkerStart([start("EVT-000001"), finished]), undefined);
});

/** A retry's starting point: the manifest is written and nothing has moved. */
function preparedRun(f, run) {
  const crash = new Error("killed after the manifest");
  assert.throws(() => applyRunRecovery({ workspace: f.root, candidate: inspectRunRecovery(loaded(f, run)), approvedBy: "Ada", now: NOW, commit: () => assert.fail("not reached"), onPrepared: () => { throw crash; } }), crash);
  return join(archiveOf(f, run), "manifest.json");
}

/** Applies one run, handing the moment before or at the rename to the caller; nothing may be recorded. */
function applyRefused(f, run, code, { onPrepared, atRename }) {
  let moves = 0;
  const rename = (from, to) => { moves += 1; if (moves === 1 && atRename) atRename(from); renameSync(from, to); };
  assert.throws(() => applyRunRecovery({ workspace: f.root, candidate: inspectRunRecovery(loaded(f, run)), approvedBy: "Ada", now: NOW, rename, onPrepared, commit: () => assert.fail("nothing is recorded") }), { code });
  assert.equal(readEvents(f).some((event) => event.type === "run.recovered"), false);
}

// verifies: B-e4318adc
test("an unexpected file or directory added before the rename stays in the checkout and nothing is in flight", () => {
  for (const add of [(dir) => writeFileSync(join(dir, "notes.txt"), "not a worker's"), (dir) => mkdirSync(join(dir, "1-codex.stdout.sessions", "empty"), { recursive: true })]) {
    const f = fixture();
    const run = interrupted(f);
    applyRefused(f, run, "run_recovery_changed", { onPrepared: () => add(join(f.root, run.runDir)) });
    assert.equal(existsSync(join(f.root, run.runDir, "brief.md")), true);
    assert.equal(existsSync(join(archiveOf(f, run), "manifest.json")), false);
    assert.equal(existsSync(join(archiveOf(f, run), "output")), false);
  }
});

// verifies: B-e4318adc
test("output staged or committed after the preview stays in the checkout, and nothing is in flight", () => {
  const stage = (f, run) => git(f.root, "add", "--", run.runDir);
  const commit = (f, run) => { stage(f, run); git(f.root, "commit", "-q", "-m", "tracks output"); };
  for (const [change, expected] of [[stage, /^A {2}/], [commit, /^$/]]) {
    const f = fixture();
    const run = interrupted(f);
    applyRefused(f, run, "run_recovery_tracked_output", { onPrepared: () => change(f, run) });
    assert.deepEqual(readFileSync(join(f.root, run.runDir, "1-codex.stdout")), LOG_BYTES);
    assert.equal(existsSync(join(archiveOf(f, run), "output")), false);
    assert.equal(existsSync(join(archiveOf(f, run), "manifest.json")), false);
    assert.match(git(f.root, "status", "--porcelain=v1", "--", run.runDir), expected, "the index still matches the files it names");
  }
});

// verifies: B-e4318adc
test("output staged at the rename goes back to the checkout with its index entries intact, and nothing is recorded", () => {
  const f = fixture();
  const run = interrupted(f);
  applyRefused(f, run, "run_recovery_tracked_output", { atRename: () => git(f.root, "add", "--", run.runDir) });
  assert.deepEqual(readFileSync(join(f.root, run.runDir, "1-codex.stdout")), LOG_BYTES);
  assert.equal(existsSync(join(archiveOf(f, run), "output")), false);
  assert.equal(existsSync(join(archiveOf(f, run), "manifest.json")), false);
  assert.doesNotMatch(git(f.root, "status", "--porcelain=v1", "--", run.runDir), /^.D/m, "no staged file shows as deleted");
});

// verifies: B-e4318adc
test("a retry after the move refuses while its path is staged, keeps the archive, and finishes once it is unstaged", () => {
  const f = fixture();
  const run = interrupted(f);
  const crash = new Error("killed after the move");
  assert.throws(() => applyRunRecovery({ workspace: f.root, candidate: inspectRunRecovery(loaded(f, run)), approvedBy: "Ada", now: NOW, commit: () => { throw crash; } }), crash);
  const output = join(archiveOf(f, run), "output");
  const source = join(f.root, run.runDir);
  const moved = inspectRunRecovery(loaded(f, run));
  assert.equal(moved.state, "moved");
  renameSync(output, source);
  git(f.root, "add", "--", run.runDir);
  renameSync(source, output);

  assert.throws(() => applyRunRecovery({ workspace: f.root, candidate: moved, approvedBy: "Ada", now: NOW, commit: () => assert.fail("nothing is recorded") }), { code: "run_recovery_tracked_output" });
  const refusal = refused(f, run, "run_recovery_tracked_output");
  assert.equal(refusal.details.archive, join(canonPath(archiveOf(f, run)), "output"), "the refusal says where the logs are");
  assert.deepEqual(readFileSync(join(output, "1-codex.stdout")), LOG_BYTES);

  git(f.root, "reset", "-q", "--", run.runDir);
  ok(gdd(f, recoverArgs(f, run, "--approved-by", "Ada")));
  assert.equal(readEvents(f).filter((event) => event.type === "run.recovered").length, 1);
  assert.equal(git(f.root, "status", "--porcelain=v1", "--untracked-files=all", "--", run.runDir), "");
});

// verifies: B-e4318adc
test("a retry after the move refuses while HEAD holds its path, and finishes once its removal is committed", () => {
  const f = fixture();
  const run = interrupted(f);
  const crash = new Error("killed after the move");
  assert.throws(() => applyRunRecovery({ workspace: f.root, candidate: inspectRunRecovery(loaded(f, run)), approvedBy: "Ada", now: NOW, commit: () => { throw crash; } }), crash);
  const output = join(archiveOf(f, run), "output");
  const source = join(f.root, run.runDir);
  renameSync(output, source);
  git(f.root, "add", "--", run.runDir);
  git(f.root, "commit", "-q", "-m", "tracks output");
  renameSync(source, output);

  refused(f, run, "run_recovery_tracked_output");
  assert.deepEqual(readFileSync(join(output, "1-codex.stdout")), LOG_BYTES);

  git(f.root, "rm", "-r", "-q", "--cached", "--", run.runDir);
  git(f.root, "commit", "-q", "-m", "removes tracked output");
  ok(gdd(f, recoverArgs(f, run, "--approved-by", "Ada")));
  assert.equal(readEvents(f).filter((event) => event.type === "run.recovered").length, 1);
});

// verifies: B-e4318adc
test("an unexpected file that arrives at the rename goes back to the checkout, and nothing is recorded", () => {
  const f = fixture();
  const run = interrupted(f);
  applyRefused(f, run, "run_recovery_changed", { atRename: (from) => writeFileSync(join(from, "notes.txt"), "arrived late") });
  assert.equal(readFileSync(join(f.root, run.runDir, "notes.txt"), "utf8"), "arrived late");
  assert.deepEqual(readFileSync(join(f.root, run.runDir, "1-codex.stdout")), LOG_BYTES);
  assert.equal(existsSync(join(archiveOf(f, run), "output")), false);
  assert.equal(existsSync(join(archiveOf(f, run), "manifest.json")), false);
});

// verifies: B-e4318adc
test("a directory replaced at the rename, by another directory or by a link, goes back to the checkout", () => {
  const swapped = fixture();
  const swappedRun = interrupted(swapped);
  applyRefused(swapped, swappedRun, "run_recovery_changed", { atRename: (from) => { renameSync(from, `${from}.aside`); runDirectory(swapped, `${DIR_STAMP}-coder`, { "brief.md": "another brief\n" }); } });
  assert.equal(readFileSync(join(swapped.root, swappedRun.runDir, "brief.md"), "utf8"), "another brief\n");
  assert.equal(existsSync(join(archiveOf(swapped, swappedRun), "output")), false);

  const linked = fixture();
  const linkedRun = interrupted(linked);
  const elsewhere = fixtureDir("gdd-run-recovery-elsewhere-");
  applyRefused(linked, linkedRun, "run_recovery_changed", { atRename: (from) => { renameSync(from, join(elsewhere, "real")); testSymlink(join(elsewhere, "real"), from, true); } });
  assert.equal(lstatSync(join(linked.root, linkedRun.runDir)).isSymbolicLink(), true, "the link went back where it stood, unfollowed");
  assert.equal(existsSync(join(archiveOf(linked, linkedRun), "output")), false);
  assert.deepEqual(readFileSync(join(elsewhere, "real", "1-codex.stdout")), LOG_BYTES);
});

// verifies: B-e4318adc
test("output the move cannot put back stays archived with its manifest, and says where it is", () => {
  const f = fixture();
  const run = interrupted(f);
  let moves = 0;
  const rename = (from, to) => {
    moves += 1;
    renameSync(from, to);
    writeFileSync(join(to, "notes.txt"), "late");
    mkdirSync(from);
    writeFileSync(join(from, "newer.txt"), "a new occupant");
  };
  assert.throws(() => applyRunRecovery({ workspace: f.root, candidate: inspectRunRecovery(loaded(f, run)), approvedBy: "Ada", now: NOW, rename, commit: () => assert.fail("nothing is recorded") }), (error) => {
    assert.equal(error.code, "run_recovery_move_failed");
    assert.equal(error.details.archive, join(canonPath(archiveOf(f, run)), "output"));
    return true;
  });
  assert.equal(moves, 1, "nothing is renamed over the new occupant");
  assert.deepEqual(readFileSync(join(archiveOf(f, run), "output", "1-codex.stdout")), LOG_BYTES);
  assert.equal(existsSync(join(archiveOf(f, run), "manifest.json")), true);
  assert.equal(readFileSync(join(f.root, run.runDir, "newer.txt"), "utf8"), "a new occupant");
});

// verifies: B-e4318adc
test("a log replaced by a link to identical bytes is not followed", () => {
  const f = fixture();
  const run = interrupted(f);
  const elsewhere = join(fixtureDir("gdd-run-recovery-elsewhere-"), "stderr");
  writeFileSync(elsewhere, "stderr\n");
  applyRefused(f, run, "run_recovery_changed", { onPrepared: () => { rmSync(join(f.root, run.runDir, "1-codex.stderr")); testSymlink(elsewhere, join(f.root, run.runDir, "1-codex.stderr")); } });
  assert.equal(existsSync(join(archiveOf(f, run), "output")), false);
});

// verifies: B-e4318adc
test("a source ancestor replaced by a link after preparation refuses, and nothing outside moves", () => {
  const f = fixture();
  const run = interrupted(f);
  const elsewhere = join(fixtureDir("gdd-run-recovery-elsewhere-"), "runs");
  const goalRuns = join(f.root, ".gdd", "runs", f.goalId);
  applyRefused(f, run, "run_recovery_changed", { onPrepared: () => { renameSync(goalRuns, elsewhere); testSymlink(elsewhere, goalRuns, true); } });
  assert.deepEqual(readFileSync(join(elsewhere, `${DIR_STAMP}-coder`, "1-codex.stdout")), LOG_BYTES);
  assert.equal(existsSync(join(archiveOf(f, run), "output")), false);
});

// verifies: B-e4318adc
test("a symbolically linked manifest refuses without being read, and an output or archive ancestor link refuses", () => {
  const manifestLink = fixture();
  const manifestRun = interrupted(manifestLink);
  const manifestPath = preparedRun(manifestLink, manifestRun);
  const real = join(fixtureDir("gdd-run-recovery-elsewhere-"), "manifest.json");
  renameSync(manifestPath, real);
  testSymlink(real, manifestPath);
  refused(manifestLink, manifestRun, "run_recovery_unsafe_path");

  const outputLink = fixture();
  const outputRun = interrupted(outputLink);
  const crash = new Error("killed after the move");
  assert.throws(() => applyRunRecovery({ workspace: outputLink.root, candidate: inspectRunRecovery(loaded(outputLink, outputRun)), approvedBy: "Ada", now: NOW, commit: () => { throw crash; } }), crash);
  const output = join(archiveOf(outputLink, outputRun), "output");
  const realOutput = join(fixtureDir("gdd-run-recovery-elsewhere-"), "output");
  renameSync(output, realOutput);
  testSymlink(realOutput, output, true);
  refused(outputLink, outputRun, "run_recovery_unsafe_path");
  assert.equal(readEvents(outputLink).some((event) => event.type === "run.recovered"), false);

  const archiveLink = fixture();
  const archiveRun = interrupted(archiveLink);
  const outside = fixtureDir("gdd-run-recovery-elsewhere-");
  testSymlink(outside, join(archiveLink.root, ".git", "gdd"), true);
  refused(archiveLink, archiveRun, "run_recovery_unsafe_path");
  assert.deepEqual(readdirSync(outside), [], "nothing is created through the link");
  assert.equal(existsSync(join(dirname(outside), "gdd")), false, "nothing is created beside the link's target either");
});

// verifies: B-e4318adc
test("a manifest of the wrong shape or with an unsafe path refuses before any file it names is read", () => {
  const edits = {
    "a traversal path": (m) => { m.files[0].path = "../../../../../HEAD"; },
    "a nested traversal path": (m) => { m.files[0].path = "1-codex.stdout.sessions/../../../HEAD.jsonl"; },
    "an absolute path": (m) => { m.files[0].path = "/etc/hosts"; },
    "a backslashed path": (m) => { m.files[0].path = "..\\HEAD"; },
    "a repeated path": (m) => { m.files[1] = { ...m.files[0] }; },
    "a path no worker writes": (m) => { m.files[0].path = "notes.txt"; },
    "a directory outside a session tree": (m) => { m.directories = ["../.."]; },
    "missing directories": (m) => { delete m.directories; },
    "an unknown top-level field": (m) => { m.extra = true; },
    "an unknown entry field": (m) => { m.files[0].extra = true; },
    "a non-numeric size": (m) => { m.files[0].bytes = "8"; },
    "a negative size": (m) => { m.files[0].bytes = -1; },
    "a malformed digest": (m) => { m.files[0].sha256 = "abc"; },
    "a non-object entry": (m) => { m.files[0] = "brief.md"; },
    "an unknown route": (m) => { m.route = "elsewhere"; },
    "the other route": (m) => { m.route = "bound"; },
    "a blank person": (m) => { m.approved_by = " "; },
    "an attestation that names someone else": (m) => { m.attestation = m.attestation.replace("Ada", "Bea"); },
    "a missing timestamp": (m) => { delete m.prepared_at; },
  };
  const f = fixture();
  const run = interrupted(f);
  const path = preparedRun(f, run);
  const original = readFileSync(path, "utf8");
  for (const [label, edit] of Object.entries(edits)) {
    const manifest = JSON.parse(original);
    edit(manifest);
    writeFileSync(path, JSON.stringify(manifest));
    assert.match(refused(f, run, "run_recovery_conflict").message, /manifest/, label);
    assert.equal(existsSync(join(f.root, run.runDir, "brief.md")), true, label);
  }
  writeFileSync(path, original);
  ok(gdd(f, recoverArgs(f, run, "--dry-run")));
});

// verifies: B-e4318adc
test("a manifest changed after preparation refuses with the source in place", () => {
  const f = fixture();
  const run = interrupted(f);
  const manifestPath = join(archiveOf(f, run), "manifest.json");
  const onPrepared = () => {
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    manifest.prepared_at = "2026-10-02T12:00:01Z";
    writeFileSync(manifestPath, JSON.stringify(manifest));
  };
  applyRefused(f, run, "run_recovery_conflict", { onPrepared });
  assert.deepEqual(readFileSync(join(f.root, run.runDir, "1-codex.stdout")), LOG_BYTES);
  assert.equal(existsSync(join(archiveOf(f, run), "output")), false);
});

// verifies: B-e4318adc
test("a file added to the archive after the move refuses the retry and records nothing", () => {
  for (const add of [(dir) => writeFileSync(join(dir, "notes.txt"), "added"), (dir) => mkdirSync(join(dir, "1-codex.stdout.sessions", "empty"), { recursive: true })]) {
    const f = fixture();
    const run = interrupted(f);
    const crash = new Error("killed after the move");
    assert.throws(() => applyRunRecovery({ workspace: f.root, candidate: inspectRunRecovery(loaded(f, run)), approvedBy: "Ada", now: NOW, commit: () => { throw crash; } }), crash);
    add(join(archiveOf(f, run), "output"));
    refused(f, run, "run_recovery_changed", "--dry-run");
    refused(f, run, "run_recovery_changed");
    assert.equal(readEvents(f).some((event) => event.type === "run.recovered"), false);
  }
});

// verifies: B-e4318adc
test("the manifest's temporary file never writes through a link left in its place", () => {
  const f = fixture();
  const run = interrupted(f);
  const outside = join(fixtureDir("gdd-run-recovery-elsewhere-"), "outside.txt");
  writeFileSync(outside, "untouched");
  mkdirSync(archiveOf(f, run), { recursive: true });
  testSymlink(outside, join(archiveOf(f, run), "manifest.json.tmp"));
  ok(gdd(f, recoverArgs(f, run, "--approved-by", "Ada")));
  assert.equal(readFileSync(outside, "utf8"), "untouched");
  assert.equal(lstatSync(join(archiveOf(f, run), "manifest.json")).isFile(), true);
});

// verifies: B-e4318adc
test("a worker file whose name a manifest could not hold refuses at the preview", { skip: process.platform === "win32" }, () => {
  const f = fixture();
  refused(f, interrupted(f, { files: { "brief.md": "b", "1-codex.stdout.sessions/a\\b.jsonl": "{}\n" } }), "run_recovery_unexpected_output", "--dry-run");
});

/** A provider on an otherwise empty PATH that says when it has started, then waits. */
function fakeProvider(f, body) {
  const bin = join(f.root, ".fixture-home", "bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "codex"), `#!/bin/sh\n${body}\n`);
  chmodSync(join(bin, "codex"), 0o755);
  return populateToolBin(bin, ["node", "bash", "sh", "sleep", "rm", "mkdir", "git", "env", "cat"]).join(delimiter);
}

function waitFor(condition, label) {
  const deadline = Date.now() + (process.platform === "win32" ? 60000 : 20000);
  return new Promise((resolve, reject) => {
    const poll = () => {
      if (condition()) return resolve();
      if (Date.now() > deadline) return reject(new Error(`timed out waiting for ${label}`));
      setTimeout(poll, 25);
    };
    poll();
  });
}

function realRunFixture(body) {
  const f = fixture();
  const pathEnv = fakeProvider(f, body);
  ok(gdd(f, ["models", "set", "--role", "coder", "--rung", "codex gpt-test low", "--approved-by", "tester"]));
  ok(gdd(f, ["session", "start", "--goal", f.goalId, "--approved-by", "Fixture human"], { now: null }));
  f.env = withPath(fixtureEnv(f), pathEnv);
  git(f.root, "add", "-A");
  git(f.root, "commit", "-q", "-m", "ladder and session");
  return f;
}

// verifies: B-e4318adc, B-26ab1999, B-ebfa5577
test("a real run keeps normal completion and sealing, and its bound output cannot be recovered once finished", () => {
  const f = realRunFixture('echo "tokens used: 3"');
  const result = spawnSync(process.execPath, [controller, "--workspace", f.root, "--actor", "agent", "--json", "run", "--role", "coder", "--goal", f.goalId], { encoding: "utf8", env: f.env });
  const report = JSON.parse(result.stdout);
  assert.equal(report.status, "succeeded", result.stdout);
  const events = readEvents(f);
  const start = events.find((event) => event.type === "run.started");
  const bound = events.find((event) => event.type === "run.output-bound");
  assert.deepEqual(Object.keys(start.payload).sort(), ["node", "role", "round", "rung"], "run.started keeps its payload");
  assert.equal(bound.payload.start_event_id, start.id);
  assert.equal(`${bound.payload.run_dir}/1-codex.stdout`, report.stdout_path);
  assert.equal(events.find((event) => event.type === "run.finished").payload.start_event_id, start.id);
  assert.equal(repositoryRevision(f.root, true).dirty, false, "a finished run stays sealed and clean");
  refused(f, { startEvent: start.id, runDir: bound.payload.run_dir }, "run_recovery_finished");
  assert.equal(existsSync(join(f.root, bound.payload.run_dir, "1-codex.stdout")), true);
});

// verifies: B-e4318adc, B-b65aa9ac
test("a run killed mid-flight refuses while live and while its session answers for it, and recovers after a person resumes the session", async () => {
  const f = realRunFixture(process.platform === "win32"
    ? '([ -r /proc/$$/winpid ] && cat /proc/$$/winpid || echo $$) > "${0%/*}/../worker.winpid"; echo started; while [ -f "${0%/*}/../worker.alive" ]; do sleep 0.2; done'
    : "echo started; sleep 60");
  const workerAlivePath = join(f.root, ".fixture-home", "worker.alive");
  if (process.platform === "win32") writeFileSync(workerAlivePath, "1\n");
  const child = spawn(process.execPath, [controller, "--workspace", f.root, "--actor", "agent", "--json", "run", "--role", "coder", "--goal", f.goalId], { env: f.env, stdio: "ignore", detached: true, windowsHide: true });
  const stopped = new Promise((resolve) => child.once("exit", resolve));
  const started = () => { const bound = readEvents(f).find((event) => event.type === "run.output-bound"); return bound && existsSync(join(f.root, bound.payload.run_dir, "1-codex.stdout")) ? bound : null; };
  await waitFor(started, "the worker to start");
  const bound = started();
  const run = { startEvent: bound.payload.start_event_id, runDir: bound.payload.run_dir };

  const live = gdd(f, recoverArgs(f, run, "--approved-by", "Ada"), { now: null });
  assert.equal(live.ok, false, JSON.stringify(live));
  assert.equal(live.code, "run_recovery_live_worker", JSON.stringify(live));

  const workerPidPath = join(f.root, ".fixture-home", "worker.winpid");
  if (process.platform === "win32") {
    await waitFor(() => existsSync(workerPidPath) && readFileSync(workerPidPath, "utf8").trim(), "worker winpid");
    rmSync(workerAlivePath, { force: true });
    spawnSync("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    const workerPid = Number(readFileSync(workerPidPath, "utf8").trim());
    if (Number.isSafeInteger(workerPid) && workerPid > 0) {
      spawnSync("taskkill.exe", ["/PID", String(workerPid), "/T", "/F"], { stdio: "ignore" });
    }
    const needle = basename(f.root).replace(/'/g, "''");
    const lingering = spawnSync("powershell.exe", ["-NoProfile", "-Command", `Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and $_.CommandLine.Contains('${needle}') } | Select-Object -ExpandProperty ProcessId`], { encoding: "utf8" });
    for (const line of lingering.stdout.trim().split(/\r?\n/)) {
      const pid = Number(line.trim());
      if (Number.isSafeInteger(pid) && pid > 0) {
        spawnSync("taskkill.exe", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" });
      }
    }
  } else process.kill(-child.pid, "SIGKILL");
  await stopped;

  const owned = gdd(f, recoverArgs(f, run, "--approved-by", "Ada"), { now: null });
  assert.equal(owned.code, "run_recovery_active_owner", JSON.stringify(owned));
  assert.match(owned.details.recovery, /session resume/);

  ok(gdd(f, ["session", "resume", "--session", owned.details.session_id, "--approved-by", "Fixture human"], { now: null }));
  const recovered = ok(gdd(f, recoverArgs(f, run, "--approved-by", "Ada"), { now: null }));
  assert.equal(recovered.route, "bound");
  assert.equal(existsSync(join(f.root, run.runDir)), false);
  assert.match(readFileSync(join(archiveOf(f, run), "output", "1-codex.stdout"), "utf8"), /started/);
  assert.equal(readEvents(f).some((event) => event.type === "run.finished"), false);
});
