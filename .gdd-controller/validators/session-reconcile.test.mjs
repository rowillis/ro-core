// Process designer: Rodney Willis
// A merge of two worktrees that each started a session comes back to one
// session a person names, with both histories kept and no time granted.
import { fixtureDir } from "./fixture-temp.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { finishReconciliation, sessionEventId, validateSessions } from "../lib/sessions.mjs";
import { installMergeBoundary } from "../lib/bundle.mjs";

const HASH_EVENT_ID = /^EVT-h[0-9a-f]{16}$/;
function appendSyntheticEvent(journalPath, body, existingEvents) {
  const usedIds = existingEvents.map((event) => event.id);
  const { id: _ignored, ...clean } = body;
  return { ...clean, id: sessionEventId(clean, usedIds) };
}

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));
const JOURNAL = ".gdd/sessions/events.jsonl";

/** The controller on the fixture, parsed. */
function gdd(root, ...command) {
  const result = spawnSync(process.execPath, [controller, "--workspace", root, "--actor", "reconcile-tester", ...command], { encoding: "utf8", env: { ...process.env, GDD_GATES_RUNNING: "1" } });
  assert.ok(result.stdout, result.stderr);
  return JSON.parse(result.stdout);
}

function git(root, ...args) {
  return spawnSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "core.longpaths=true", "-c", "core.autocrlf=false", ...args], { encoding: "utf8" });
}

function commitAll(root, message) {
  git(root, "add", "-A");
  assert.equal(git(root, "commit", "--quiet", "-m", message).status, 0);
}

const T0 = "2026-11-01T10:00:00.000Z";
const T1 = "2026-11-01T10:05:00.000Z";
const LATER = "2026-11-01T10:30:00.000Z";

/** Two branches that each started a session, merged so the journal conflicts. */
function merged() {
  const root = fixtureDir("session-reconcile-");
  git(root, "init", "--quiet", "--initial-branch=main");
  assert.equal(gdd(root, "init").ok, true);
  const goal = gdd(root, "goal", "start", "--title", "Merged", "--outcome", "It merges", "--success", "It merges", "--legacy-source", "reconcile fixture", "--approved-by", "Test Approver").goal_id;
  commitAll(root, "base");
  git(root, "checkout", "--quiet", "-b", "praise");
  const praise = gdd(root, "session", "start", "--goal", goal, "--interval-seconds", "3600", "--approved-by", "Praise human", "--now", T0).event.session_id;
  commitAll(root, "praise session");
  git(root, "checkout", "--quiet", "main");
  const main = gdd(root, "session", "start", "--goal", goal, "--interval-seconds", "7200", "--approved-by", "Main human", "--now", T1).event.session_id;
  commitAll(root, "main session");
  assert.notEqual(praise, main);
  git(root, "merge", "--no-commit", "praise");
  return { root, goal, praise, main, journal: join(root, JOURNAL) };
}

const reconcile = (f, ...extra) => gdd(f.root, "session", "reconcile", "--select", f.praise, "--from", "HEAD", "--from", "MERGE_HEAD", "--approved-by", "Rodney", "--now", LATER, ...extra);
const events = (f) => readFileSync(f.journal, "utf8").trim().split("\n").map((line) => JSON.parse(line));
const sessionDirs = (f) => readdirSync(join(f.root, ".gdd/sessions")).filter((name) => name.startsWith("SESSION-"));
const refJournal = (f, ref) => git(f.root, "show", `${ref}:${JOURNAL}`).stdout;
const snapshotOf = (f, id) => JSON.parse(readFileSync(join(f.root, ".gdd/sessions", id, "session.json"), "utf8"));

/** Make the merged tree hold one readable journal, as a person resolving the conflict would. */
function resolveToMain(f) { writeFileSync(f.journal, refJournal(f, "HEAD")); git(f.root, "add", JOURNAL); }

// verifies: B-700d3fde
test("ambiguity refuses until a named session is reconciled, then goal work runs and both histories stay whole", () => {
  const f = merged();
  resolveToMain(f);
  assert.equal(gdd(f.root, "work", "add", "--goal", f.goal, "--title", "Blocked", "--capability", "implement").code, "session_time_unknown");
  const before = { main: refJournal(f, "HEAD"), praise: refJournal(f, "MERGE_HEAD") };
  assert.match(before.main, /EVT-h[0-9a-f]{16}/);
  assert.match(before.praise, /EVT-h[0-9a-f]{16}/);
  const result = reconcile(f);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(sessionDirs(f), [f.praise]);
  const archive = join(f.root, result.reconciliation.archive);
  const kept = readdirSync(join(archive, "journals")).map((name) => readFileSync(join(archive, "journals", name), "utf8"));
  assert.ok(kept.includes(before.main) && kept.includes(before.praise));
  assert.equal(existsSync(join(archive, "snapshots", f.main)), true);
  assert.ok(readFileSync(f.journal, "utf8").startsWith(before.praise), "the selected journal keeps its bytes and ids");
  assert.equal(events(f).length, 2);
  for (const event of events(f)) assert.match(event.id, HASH_EVENT_ID);
  assert.equal(new Set(events(f).map((event) => event.id)).size, 2);
  assert.equal(events(f)[0].id, JSON.parse(before.praise.trim().split("\n")[0]).id);
  const summary = result.reconciliation.sources.flatMap((source) => source.sessions);
  assert.deepEqual(new Set(summary.map((item) => item.approved_by)), new Set(["Main human", "Praise human"]));
  assert.equal(result.reconciliation.approved_by, "Rodney");
  const work = gdd(f.root, "work", "add", "--goal", f.goal, "--title", "Now it runs", "--capability", "implement");
  assert.equal(work.ok, true, JSON.stringify(work));
  commitAll(f.root, "merge");
  assert.equal(git(f.root, "log", "-1", "--format=%p").stdout.trim().split(" ").length, 2);
});

// verifies: B-700d3fde
test("reconcile runs on a conflicted merge and keeps the conflicted bytes", () => {
  const f = merged();
  assert.match(readFileSync(f.journal, "utf8"), /<<<<<<</);
  const raw = readFileSync(f.journal, "utf8");
  const result = reconcile(f);
  assert.equal(result.ok, true, JSON.stringify(result));
  const dir = join(f.root, result.reconciliation.archive, "journals");
  const conflicted = readdirSync(dir).find((name) => name.endsWith(".conflicted"));
  assert.equal(readFileSync(join(dir, conflicted), "utf8"), raw);
});

// verifies: B-700d3fde
test("reconcile preserves the selected clock and a due checkpoint stays due", () => {
  const f = merged();
  resolveToMain(f);
  const before = JSON.parse(refJournal(f, "MERGE_HEAD").trim().split("\n").at(-1)).payload.record;
  const late = "2026-11-01T12:00:00.000Z";
  const result = gdd(f.root, "session", "reconcile", "--select", f.praise, "--from", "HEAD", "--from", "MERGE_HEAD", "--approved-by", "Rodney", "--now", late);
  assert.equal(result.ok, true, JSON.stringify(result));
  const after = snapshotOf(f, f.praise);
  assert.deepEqual({ ...after, recorded_at: null }, { ...before, recorded_at: null });
  assert.equal(after.recorded_at, late);
  assert.equal(after.approved_by, "Praise human", "the reconciling person is not recorded as a new time agreement");
  assert.equal(result.session.checkpoint_due, true);
  assert.equal(gdd(f.root, "session", "status", "--session", f.praise, "--now", late).checkpoint_due, true);
});

// verifies: B-700d3fde
test("replay writes no second event, and a different selection refuses", () => {
  const f = merged();
  resolveToMain(f);
  assert.equal(reconcile(f).ok, true);
  const bytes = readFileSync(f.journal, "utf8");
  const again = reconcile(f);
  assert.equal(again.replayed, true);
  assert.equal(again.applied, false);
  assert.equal(readFileSync(f.journal, "utf8"), bytes);
  const other = gdd(f.root, "session", "reconcile", "--select", f.main, "--from", "HEAD", "--from", "MERGE_HEAD", "--approved-by", "Rodney", "--now", LATER);
  assert.equal(other.code, "session_already_reconciled");
  assert.equal(readFileSync(f.journal, "utf8"), bytes);
});

// verifies: B-700d3fde
test("a rerun finishes a reconciliation interrupted before or after its journal write", () => {
  const f = merged();
  resolveToMain(f);
  const saved = fixtureDir("session-reconcile-saved-");
  cpSync(join(f.root, ".gdd/sessions"), saved, { recursive: true });
  const first = reconcile(f);
  assert.equal(first.ok, true);
  const committed = readFileSync(f.journal, "utf8");
  // Interrupted after the journal: both directories and the old snapshot are back.
  for (const id of [f.main, f.praise]) { rmSync(join(f.root, ".gdd/sessions", id), { recursive: true, force: true }); cpSync(join(saved, id), join(f.root, ".gdd/sessions", id), { recursive: true }); }
  assert.equal(gdd(f.root, "work", "add", "--goal", f.goal, "--title", "Still blocked", "--capability", "implement").code, "session_time_unknown");
  const finished = reconcile(f);
  assert.equal(finished.replayed, true);
  assert.deepEqual(sessionDirs(f), [f.praise]);
  assert.equal(readFileSync(f.journal, "utf8"), committed);
  assert.equal(gdd(f.root, "work", "add", "--goal", f.goal, "--title", "Runs", "--capability", "implement").ok, true);
  // Interrupted before the journal: the archive is written, the sessions are untouched.
  const g = merged();
  resolveToMain(g);
  const dry = reconcile(g, "--dry-run");
  assert.equal(dry.applied, false);
  assert.equal(existsSync(join(g.root, dry.reconciliation.archive)), false);
  assert.equal(sessionDirs(g).length, 2);
  const untouched = fixtureDir("session-reconcile-untouched-");
  cpSync(join(g.root, ".gdd/sessions"), untouched, { recursive: true });
  assert.equal(reconcile(g).ok, true);
  const archive = join(g.root, dry.reconciliation.archive);
  const held = fixtureDir("session-reconcile-held-");
  cpSync(archive, held, { recursive: true });
  rmSync(join(g.root, ".gdd/sessions"), { recursive: true });
  cpSync(untouched, join(g.root, ".gdd/sessions"), { recursive: true });
  cpSync(held, archive, { recursive: true });
  const done = reconcile(g);
  assert.equal(done.applied, true);
  assert.equal(done.reconciliation.id, dry.reconciliation.id);
  assert.equal(events(g).length, 2);
  assert.deepEqual(sessionDirs(g), [g.praise]);
});

// verifies: B-700d3fde
test("malformed history refuses with nothing written", () => {
  const f = merged();
  resolveToMain(f);
  writeFileSync(f.journal, `${readFileSync(f.journal, "utf8")}{not json\n`);
  git(f.root, "add", JOURNAL);
  const bytes = readFileSync(f.journal, "utf8");
  const result = reconcile(f);
  assert.equal(result.code, "session_journal_malformed");
  assert.equal(readFileSync(f.journal, "utf8"), bytes);
  assert.equal(existsSync(join(f.root, ".gdd/sessions/reconciled")), false);
  assert.equal(sessionDirs(f).length, 2);
});

// verifies: B-700d3fde
test("an unreadable working snapshot refuses with nothing written, and every archived snapshot is JSON", () => {
  const f = merged();
  resolveToMain(f);
  const file = join(f.root, ".gdd/sessions", f.main, "session.json");
  const good = readFileSync(file, "utf8");
  const journal = readFileSync(f.journal, "utf8");
  for (const bad of [`<<<<<<< HEAD\n${good}=======\n${good}>>>>>>> praise\n`, "{not json\n", "[]\n"]) {
    writeFileSync(file, bad);
    const result = reconcile(f);
    assert.equal(result.code, "session_journal_malformed", JSON.stringify(result));
    assert.equal(result.details.session_id, f.main);
    assert.equal(readFileSync(f.journal, "utf8"), journal);
    assert.equal(readFileSync(file, "utf8"), bad);
    assert.equal(existsSync(join(f.root, ".gdd/sessions/reconciled")), false);
    assert.equal(sessionDirs(f).length, 2);
  }
  writeFileSync(file, good);
  const result = reconcile(f);
  assert.equal(result.ok, true, JSON.stringify(result));
  const root = join(f.root, result.reconciliation.archive, "snapshots");
  for (const id of readdirSync(root)) for (const name of readdirSync(join(root, id))) JSON.parse(readFileSync(join(root, id, name), "utf8"));
});

// verifies: B-700d3fde
test("unknown commits and sessions refuse, and a session with no journal cannot be selected", () => {
  const f = merged();
  resolveToMain(f);
  assert.equal(gdd(f.root, "session", "reconcile", "--select", f.praise, "--from", "no-such-ref", "--approved-by", "R", "--now", LATER).code, "session_source_unreadable");
  assert.equal(gdd(f.root, "session", "reconcile", "--select", "SESSION-000000", "--from", "HEAD", "--from", "MERGE_HEAD", "--approved-by", "R", "--now", LATER).code, "no_such_session");
  assert.equal(gdd(f.root, "session", "reconcile", "--select", f.praise, "--from", "HEAD", "--from", "MERGE_HEAD", "--now", LATER).ok, false);
  assert.equal(gdd(f.root, "session", "reconcile", "--select", f.praise, "--from", "HEAD", "--from", "MERGE_HEAD", "--approved-by", "R", "--now", "2026-11-01T09:00:00.000Z").code, "session_time_unknown");
  assert.equal(sessionDirs(f).length, 2);
});

// verifies: B-700d3fde
test("one session continued on both sides refuses until a person names the side", () => {
  const root = fixtureDir("session-reconcile-fork-");
  git(root, "init", "--quiet", "--initial-branch=main");
  gdd(root, "init");
  const goal = gdd(root, "goal", "start", "--title", "Fork", "--outcome", "It forks", "--success", "It forks", "--legacy-source", "fork fixture", "--approved-by", "Test Approver").goal_id;
  const id = gdd(root, "session", "start", "--goal", goal, "--interval-seconds", "3600", "--approved-by", "Human", "--now", T0).event.session_id;
  commitAll(root, "base");
  git(root, "checkout", "--quiet", "-b", "side");
  assert.equal(gdd(root, "session", "resume", "--session", id, "--approved-by", "Side human", "--now", T1).ok, true);
  commitAll(root, "side");
  git(root, "checkout", "--quiet", "main");
  assert.equal(gdd(root, "session", "resume", "--session", id, "--approved-by", "Main human", "--now", T1).ok, true);
  commitAll(root, "main");
  git(root, "merge", "--no-commit", "side");
  const snapshot = `.gdd/sessions/${id}/session.json`;
  // Both sides changed the snapshot, so the merge leaves it holding conflict markers.
  assert.match(readFileSync(join(root, snapshot), "utf8"), /^<{7}/m);
  const base = ["session", "reconcile", "--select", id, "--from", "HEAD", "--from", "MERGE_HEAD", "--approved-by", "Rodney", "--now", LATER];
  const conflicted = gdd(root, ...base, "--select-from", "MERGE_HEAD");
  assert.equal(conflicted.code, "session_journal_malformed", JSON.stringify(conflicted));
  assert.equal(conflicted.details.session_id, id);
  assert.match(conflicted.details.recovery, /git checkout HEAD --/);
  assert.equal(existsSync(join(root, ".gdd/sessions/reconciled")), false, "a conflicted snapshot is never archived as a canonical record");
  assert.match(readFileSync(join(root, snapshot), "utf8"), /^<{7}/m);
  git(root, "checkout", "HEAD", "--", snapshot);
  assert.equal(gdd(root, ...base).code, "session_history_forked");
  const chosen = gdd(root, ...base, "--select-from", "MERGE_HEAD");
  assert.equal(chosen.ok, true, JSON.stringify(chosen));
  assert.equal(JSON.parse(readFileSync(join(root, ".gdd/sessions", id, "session.json"), "utf8")).approved_by, "Side human");
});

// verifies: B-700d3fde
test("a live admitted action refuses; a dead one stays visible and still needs resume", async () => {
  const f = merged();
  resolveToMain(f);
  const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 300000)"]);
  const inject = (pid) => {
    const lines = refJournal(f, "MERGE_HEAD").trim().split("\n");
    const event = JSON.parse(lines.at(-1));
    const action = { id: "ACTION-x", goal_id: f.goal, started_at: event.timestamp, owner_pid: pid, command: "run", delegated: false };
    return { event, action };
  };
  try {
    const { event, action } = inject(child.pid);
    git(f.root, "merge", "--abort");
    git(f.root, "checkout", "--quiet", "praise");
    const existing = readFileSync(f.journal, "utf8").trim().split("\n").map(JSON.parse);
    const session = { ...event.payload.record, active_action: action };
    const next = appendSyntheticEvent(f.journal, { ...event, operation_id: "op-injected-action", type: "session.updated", payload: { intent: "inject", result: { active_action: action }, record: session } }, existing);
    writeFileSync(f.journal, `${readFileSync(f.journal, "utf8")}${JSON.stringify(next)}\n`);
    writeFileSync(join(f.root, ".gdd/sessions", f.praise, "session.json"), `${JSON.stringify(session, null, 2)}\n`);
    commitAll(f.root, "admitted");
    git(f.root, "checkout", "--quiet", "main");
    git(f.root, "merge", "--no-commit", "praise");
    resolveToMain(f);
    assert.equal(reconcile(f).code, "session_busy");
  } finally { child.kill(); }
  await new Promise((resolve) => child.once("exit", resolve));
  const result = reconcile(f);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(result.reconciliation.unfinished_actions, [{ session_id: f.praise, action_id: "ACTION-x" }]);
  assert.equal(snapshotOf(f, f.praise).active_action.id, "ACTION-x");
  const resumed = gdd(f.root, "session", "resume", "--session", f.praise, "--approved-by", "Rodney", "--now", LATER);
  assert.equal(resumed.ok, true, JSON.stringify(resumed));
  assert.equal(snapshotOf(f, f.praise).active_action, null);
  assert.equal(snapshotOf(f, f.praise).stretch, 2);
});

/** One session started on main, then continued on two branches that each enrolled a goal, merged. */
function sameSession(onSide = () => {}, { resolve = true } = {}) {
  const root = fixtureDir("session-reconcile-same-");
  git(root, "init", "--quiet", "--initial-branch=main");
  gdd(root, "init");
  const goal = gdd(root, "goal", "start", "--title", "Shared", "--outcome", "It shares", "--success", "It shares", "--legacy-source", "same fixture", "--approved-by", "Test Approver").goal_id;
  const id = gdd(root, "session", "start", "--goal", goal, "--interval-seconds", "3600", "--approved-by", "Human", "--now", T0).event.session_id;
  commitAll(root, "base");
  git(root, "checkout", "--quiet", "-b", "side");
  const sideGoal = gdd(root, "goal", "start", "--title", "Side", "--outcome", "Side work", "--success", "Side work", "--legacy-source", "same fixture side", "--approved-by", "Test Approver", "--now", T1).goal_id;
  onSide(root, id, sideGoal);
  commitAll(root, "side");
  git(root, "checkout", "--quiet", "main");
  const mainGoal = gdd(root, "goal", "start", "--title", "Main", "--outcome", "Main work", "--success", "Main work", "--legacy-source", "same fixture main", "--approved-by", "Test Approver", "--now", T1).goal_id;
  commitAll(root, "main");
  git(root, "merge", "--no-commit", "side");
  // Both sides rewrote the snapshot; reconciliation rewrites it from the journal.
  if (resolve) git(root, "checkout", "HEAD", "--", `.gdd/sessions/${id}/session.json`);
  return { root, id, goal, sideGoal, mainGoal, journal: join(root, JOURNAL) };
}

// verifies: B-700d3fde
test("one session continued on two branches reconciles with no person, keeping one side's ids and replaying the other's", () => {
  const f = sameSession();
  const main = refJournal(f, "HEAD").trim().split("\n");
  const side = refJournal(f, "MERGE_HEAD").trim().split("\n");
  const shared = main.findIndex((line, index) => line !== side[index]);
  assert.ok(shared > 0 && side.length > shared, "the sides share a prefix and then differ");
  const result = gdd(f.root, "session", "reconcile", "--select", f.id, "--from", "HEAD", "--from", "MERGE_HEAD", "--now", LATER);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.reconciliation.approved_by, null);
  const after = events(f);
  assert.deepEqual(after.slice(0, main.length).map((event) => JSON.stringify(event)), main, "the base side keeps its bytes and ids");
  const replayed = after.slice(main.length, -1);
  const later = side.slice(shared).map((line) => JSON.parse(line));
  assert.equal(replayed.length, later.length);
  for (const [index, event] of replayed.entries()) {
    assert.match(event.id, /^EVT-h[0-9a-f]{16}$/);
    const { id: _a, ...kept } = event;
    const { id: _b, ...original } = later[index];
    assert.deepEqual(kept, original, "a replayed event changes only its id");
  }
  assert.equal(after.at(-1).type, "session.reconciled");
  assert.match(after.at(-1).id, /^EVT-h[0-9a-f]{16}$/);
  assert.equal(new Set(after.map((event) => event.id)).size, after.length);
  const record = snapshotOf(f, f.id);
  for (const goal of [f.goal, f.sideGoal, f.mainGoal]) assert.ok(record.goal_ids.includes(goal), goal);
  assert.deepEqual(readdirSync(join(f.root, ".gdd/sessions")).filter((name) => name.startsWith("SESSION-")), [f.id]);
  const work = gdd(f.root, "work", "add", "--goal", f.sideGoal, "--title", "Runs", "--capability", "implement", "--now", LATER);
  assert.equal(work.ok, true, JSON.stringify(work));
});

// verifies: B-700d3fde
test("a same-session replay whose events predate the kept side's last event keeps the clock known and admits the next dispatch", () => {
  const root = fixtureDir("session-reconcile-interleaved-");
  git(root, "init", "--quiet", "--initial-branch=main");
  gdd(root, "init");
  const goal = gdd(root, "goal", "start", "--title", "Shared", "--outcome", "It shares", "--success", "It shares", "--legacy-source", "interleaved fixture", "--approved-by", "Test Approver").goal_id;
  const id = gdd(root, "session", "start", "--goal", goal, "--interval-seconds", "3600", "--approved-by", "Human", "--now", T0).event.session_id;
  commitAll(root, "base");
  git(root, "checkout", "--quiet", "-b", "side");
  const sideGoal = gdd(root, "goal", "start", "--title", "Side", "--outcome", "Side work", "--success", "Side work", "--legacy-source", "interleaved side", "--approved-by", "Test Approver", "--now", T1).goal_id;
  commitAll(root, "side");
  git(root, "checkout", "--quiet", "main");
  // Main is longer, so it is kept, and it worked after the side did: the side's replayed event is older than main's last.
  gdd(root, "goal", "start", "--title", "Main", "--outcome", "Main work", "--success", "Main work", "--legacy-source", "interleaved main", "--approved-by", "Test Approver", "--now", "2026-11-01T10:10:00.000Z");
  gdd(root, "goal", "start", "--title", "Main two", "--outcome", "Main two work", "--success", "Main two work", "--legacy-source", "interleaved main two", "--approved-by", "Test Approver", "--now", "2026-11-01T10:15:00.000Z");
  commitAll(root, "main");
  git(root, "merge", "--no-commit", "side");
  git(root, "checkout", "HEAD", "--", `.gdd/sessions/${id}/session.json`);
  const f = { root, journal: join(root, JOURNAL) };
  const mainLength = refJournal(f, "HEAD").trim().split("\n").length;
  const result = gdd(root, "session", "reconcile", "--select", id, "--from", "HEAD", "--from", "MERGE_HEAD", "--now", LATER);
  assert.equal(result.ok, true, JSON.stringify(result));
  const after = events(f);
  assert.ok(Date.parse(after[mainLength].timestamp) < Date.parse(after[mainLength - 1].timestamp), "the replayed event is older than the kept side's last");
  const status = gdd(root, "session", "status", "--session", id, "--now", LATER);
  assert.equal(status.timing, "known", JSON.stringify(status));
  assert.equal(status.remaining_ms, 3600000 - (Date.parse(LATER) - Date.parse(T0)));
  assert.equal(result.session.remaining_ms, status.remaining_ms);
  const work = gdd(root, "work", "add", "--goal", sideGoal, "--title", "Runs", "--capability", "implement", "--now", LATER);
  assert.equal(work.ok, true, JSON.stringify(work));
  const admitted = gdd(root, "next", "--goal", sideGoal, "--json", "--now", LATER);
  assert.notEqual(admitted.code, "session_time_unknown", JSON.stringify(admitted));
});

// verifies: B-700d3fde
test("a same-session merge grants no time: the selected side's clock, waits and authorization are unchanged", () => {
  const f = sameSession();
  const before = JSON.parse(refJournal(f, "HEAD").trim().split("\n").at(-1)).payload.record;
  const result = gdd(f.root, "session", "reconcile", "--select", f.id, "--from", "HEAD", "--from", "MERGE_HEAD", "--now", LATER);
  assert.equal(result.ok, true, JSON.stringify(result));
  const after = snapshotOf(f, f.id);
  assert.deepEqual({ ...after, recorded_at: null, goal_ids: null }, { ...before, recorded_at: null, goal_ids: null });
  assert.deepEqual(after.waits, before.waits);
  assert.equal(after.recorded_at, LATER);
  assert.deepEqual(new Set(after.goal_ids), new Set([...before.goal_ids, f.sideGoal]));
  const status = gdd(f.root, "session", "status", "--session", f.id, "--now", LATER);
  // The deadline still runs from the selected side's own start: nothing moved it.
  const elapsed = Date.parse(LATER) - Date.parse(before.started_at);
  assert.equal(status.elapsed_working_ms, elapsed);
  assert.equal(status.remaining_ms, before.interval_ms - elapsed);
  assert.equal(status.checkpoint_due, false);
  assert.deepEqual(result.session.remaining_ms, status.remaining_ms);
});

// verifies: B-700d3fde
test("without a person, different sessions and a same session that cannot be replayed refuse with nothing written", () => {
  const f = merged();
  resolveToMain(f);
  const bytes = readFileSync(f.journal, "utf8");
  const different = gdd(f.root, "session", "reconcile", "--select", f.praise, "--from", "HEAD", "--from", "MERGE_HEAD", "--now", LATER);
  assert.equal(different.code, "human_authorization_required", JSON.stringify(different));
  assert.equal(readFileSync(f.journal, "utf8"), bytes);
  assert.equal(existsSync(join(f.root, ".gdd/sessions/reconciled")), false);
  assert.equal(sessionDirs(f).length, 2);
  const root = fixtureDir("session-reconcile-unreplayable-");
  git(root, "init", "--quiet", "--initial-branch=main");
  gdd(root, "init");
  const goal = gdd(root, "goal", "start", "--title", "Fork", "--outcome", "It forks", "--success", "It forks", "--legacy-source", "fork fixture", "--approved-by", "Test Approver").goal_id;
  const id = gdd(root, "session", "start", "--goal", goal, "--interval-seconds", "3600", "--approved-by", "Human", "--now", T0).event.session_id;
  commitAll(root, "base");
  git(root, "checkout", "--quiet", "-b", "side");
  assert.equal(gdd(root, "session", "resume", "--session", id, "--approved-by", "Side human", "--now", T1).ok, true);
  commitAll(root, "side");
  git(root, "checkout", "--quiet", "main");
  // Each side granted its own stretch, so neither side's history replays after the other's.
  assert.equal(gdd(root, "session", "resume", "--session", id, "--approved-by", "Main human", "--now", T1).ok, true);
  commitAll(root, "main");
  git(root, "merge", "--no-commit", "side");
  git(root, "checkout", "HEAD", "--", `.gdd/sessions/${id}/session.json`);
  const journal = readFileSync(join(root, JOURNAL), "utf8");
  const forked = gdd(root, "session", "reconcile", "--select", id, "--from", "HEAD", "--from", "MERGE_HEAD", "--now", LATER);
  assert.equal(forked.code, "session_history_forked", JSON.stringify(forked));
  assert.equal(readFileSync(join(root, JOURNAL), "utf8"), journal);
  assert.equal(existsSync(join(root, ".gdd/sessions/reconciled")), false);
});

const reconcileSame = (f, ...extra) => gdd(f.root, "session", "reconcile", "--select", f.id, "--from", "HEAD", "--from", "MERGE_HEAD", "--now", LATER, ...extra);

// verifies: B-700d3fde
test("a same-session replay archives every source journal and snapshot byte for byte before its journal write", () => {
  const f = sameSession();
  const journals = ["HEAD", "MERGE_HEAD"].map((ref) => refJournal(f, ref));
  const snapshots = ["HEAD", "MERGE_HEAD"].map((ref) => git(f.root, "show", `${ref}:.gdd/sessions/${f.id}/session.json`).stdout);
  const sessions = fixtureDir("session-reconcile-same-saved-");
  cpSync(join(f.root, ".gdd/sessions"), sessions, { recursive: true });
  const dry = reconcileSame(f, "--dry-run");
  assert.equal(dry.applied, false, JSON.stringify(dry));
  const archive = join(f.root, dry.reconciliation.archive);
  assert.equal(existsSync(archive), false);
  const result = reconcileSame(f);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.reconciliation.id, dry.reconciliation.id);
  const kept = readdirSync(join(archive, "journals")).map((name) => readFileSync(join(archive, "journals", name), "utf8"));
  for (const journal of journals) assert.ok(kept.includes(journal), "each source journal is archived whole");
  const held = readdirSync(join(archive, "snapshots", f.id)).map((name) => readFileSync(join(archive, "snapshots", f.id, name), "utf8"));
  for (const snapshot of snapshots) assert.ok(held.includes(snapshot), "each source snapshot is archived whole");
  // Interrupted before the journal write: the archive stands and the sessions are as they were; a rerun commits once.
  const committed = readFileSync(f.journal, "utf8");
  const heldArchive = fixtureDir("session-reconcile-same-held-");
  cpSync(archive, heldArchive, { recursive: true });
  rmSync(join(f.root, ".gdd/sessions"), { recursive: true });
  cpSync(sessions, join(f.root, ".gdd/sessions"), { recursive: true });
  cpSync(heldArchive, archive, { recursive: true });
  const done = reconcileSame(f);
  assert.equal(done.applied, true, JSON.stringify(done));
  assert.equal(done.reconciliation.id, dry.reconciliation.id);
  assert.equal(readFileSync(f.journal, "utf8"), committed);
  assert.equal(events(f).filter((event) => event.type === "session.reconciled").length, 1);
});

// verifies: B-700d3fde
test("a rerun of a same-session replay interrupted after its journal write finishes it without a second event", () => {
  const f = sameSession();
  const snapshot = join(f.root, ".gdd/sessions", f.id, "session.json");
  const stale = readFileSync(snapshot, "utf8");
  assert.equal(reconcileSame(f).ok, true);
  const committed = readFileSync(f.journal, "utf8");
  const fresh = readFileSync(snapshot, "utf8");
  writeFileSync(snapshot, stale);
  const finished = reconcileSame(f);
  assert.equal(finished.replayed, true, JSON.stringify(finished));
  assert.deepEqual(finished.finished, ["snapshot"]);
  assert.equal(readFileSync(f.journal, "utf8"), committed);
  assert.equal(readFileSync(snapshot, "utf8"), fresh);
  const again = reconcileSame(f);
  assert.equal(again.replayed, true);
  assert.equal(again.applied, false);
  assert.equal(readFileSync(f.journal, "utf8"), committed);
  assert.equal(events(f).filter((event) => event.type === "session.reconciled").length, 1);
});

// verifies: B-700d3fde
test("a same-session merge with a possibly live admitted action refuses session_busy with nothing written, with or without a person", async () => {
  const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 300000)"]);
  try {
    const f = sameSession((root, id, goal) => {
      const journal = join(root, JOURNAL);
      const event = JSON.parse(readFileSync(journal, "utf8").trim().split("\n").at(-1));
      const action = { id: "ACTION-live", goal_id: goal, started_at: event.timestamp, owner_pid: child.pid, command: "run", delegated: false };
      const record = { ...event.payload.record, active_action: action };
      const existing = readFileSync(journal, "utf8").trim().split("\n").map(JSON.parse);
      const next = appendSyntheticEvent(journal, { ...event, operation_id: "op-injected-live", type: "session.updated", payload: { intent: "inject", result: { active_action: action }, record } }, existing);
      writeFileSync(journal, `${readFileSync(journal, "utf8")}${JSON.stringify(next)}\n`);
      writeFileSync(join(root, ".gdd/sessions", id, "session.json"), `${JSON.stringify(record, null, 2)}\n`);
    });
    const bytes = readFileSync(f.journal, "utf8");
    const unattended = reconcileSame(f);
    assert.equal(unattended.code, "session_busy", JSON.stringify(unattended));
    const attended = reconcileSame(f, "--select-from", "MERGE_HEAD", "--approved-by", "Rodney");
    assert.equal(attended.code, "session_busy", JSON.stringify(attended));
    assert.equal(readFileSync(f.journal, "utf8"), bytes);
    assert.equal(existsSync(join(f.root, ".gdd/sessions/reconciled")), false);
  } finally { child.kill(); }
  await new Promise((resolve) => child.once("exit", resolve));
});

// verifies: B-700d3fde
test("mid-merge with both session files conflicted, the refusal names the exact recovery and either side's checkout completes with no person", () => {
  for (const side of ["HEAD", "MERGE_HEAD"]) {
    const f = sameSession(() => {}, { resolve: false });
    const snapshot = `.gdd/sessions/${f.id}/session.json`;
    const unmerged = git(f.root, "ls-files", "--unmerged", "--", JOURNAL, snapshot).stdout;
    assert.ok(unmerged.includes(JOURNAL) && unmerged.includes(snapshot), "a real merge leaves both session files conflicted");
    const refused = reconcileSame(f);
    assert.equal(refused.code, "session_journal_malformed", JSON.stringify(refused));
    assert.equal(refused.details.recovery, `git checkout HEAD -- ${JOURNAL} ${snapshot}`);
    assert.equal(existsSync(join(f.root, ".gdd/sessions/reconciled")), false, "a refusal writes nothing");
    git(f.root, "checkout", side, "--", JOURNAL, snapshot);
    const done = reconcileSame(f);
    assert.equal(done.ok, true, `${side} ${JSON.stringify(done)}`);
    assert.equal(done.reconciliation.approved_by, null);
    const record = snapshotOf(f, f.id);
    for (const goal of [f.goal, f.sideGoal, f.mainGoal]) assert.ok(record.goal_ids.includes(goal), `${side} ${goal}`);
    assert.equal(events(f).filter((event) => event.type === "session.reconciled").length, 1);
    commitAll(f.root, "merge");
    assert.equal(git(f.root, "log", "-1", "--format=%p").stdout.trim().split(" ").length, 2);
  }
});

// verifies: B-700d3fde
test("one session present needs no reconciling", () => {
  const root = fixtureDir("session-reconcile-one-");
  git(root, "init", "--quiet", "--initial-branch=main");
  gdd(root, "init");
  const id = gdd(root, "session", "start", "--interval-seconds", "3600", "--approved-by", "Human", "--now", T0).event.session_id;
  commitAll(root, "base");
  assert.equal(gdd(root, "session", "reconcile", "--select", id, "--from", "HEAD", "--approved-by", "Rodney", "--now", LATER).code, "session_reconcile_not_needed");
});

/** An event apart from its position: a replay changes only the id. */
const identity = ({ id: _id, ...rest }) => JSON.stringify(rest);
const journalAt = (root, ref) => git(root, "cat-file", "blob", `${ref}:${JOURNAL}`).stdout.trim().split("\n").map((line) => JSON.parse(line));
const at = (minute) => `2026-11-01T10:${String(minute).padStart(2, "0")}:00.000Z`;

/** Merge a branch in, leave the journal conflicted as git does, and reconcile with no person. */
function mergeAndReconcile(root, id, branch, now) {
  const merge = git(root, "merge", "--no-commit", "--no-ff", branch);
  assert.equal(git(root, "rev-parse", "-q", "--verify", "MERGE_HEAD").status, 0, `${branch} ${merge.stdout}${merge.stderr}`);
  git(root, "checkout", "HEAD", "--", `.gdd/sessions/${id}/session.json`);
  const sides = ["HEAD", "MERGE_HEAD"].map((ref) => journalAt(root, ref));
  const result = gdd(root, "session", "reconcile", "--select", id, "--from", "HEAD", "--from", "MERGE_HEAD", "--now", now);
  assert.equal(result.ok, true, `${branch} ${JSON.stringify(result)}`);
  assert.equal(result.reconciliation.approved_by, null, "no person reconciled this merge");
  return { result, sides, after: readFileSync(join(root, JOURNAL), "utf8").trim().split("\n").map((line) => JSON.parse(line)) };
}

/** Every distinct event either side recorded is in the journal exactly once, before the new reconciliation. */
function holdsEachOnce(after, ...journals) {
  const distinct = new Set(journals.flat().map(identity));
  const kept = after.slice(0, -1).map(identity);
  for (const key of distinct) assert.equal(kept.filter((item) => item === key).length, 1, `held once: ${key.slice(0, 160)}`);
  assert.equal(kept.length, distinct.size, "nothing outside the sides' histories was added");
  assert.equal(after.at(-1).type, "session.reconciled");
  assert.equal(new Set(after.map((event) => event.id)).size, after.length);
  for (const event of after) assert.match(event.id, HASH_EVENT_ID);
}

function sessionRepository(prefix) {
  const root = fixtureDir(prefix);
  git(root, "init", "--quiet", "--initial-branch=main");
  gdd(root, "init");
  const goal = gdd(root, "goal", "start", "--title", "Shared", "--outcome", "It shares", "--success", "It shares", "--legacy-source", "repeat fixture", "--approved-by", "Test Approver").goal_id;
  const id = gdd(root, "session", "start", "--goal", goal, "--interval-seconds", "3600", "--approved-by", "Human", "--now", T0).event.session_id;
  commitAll(root, "base");
  const enroll = (title, minute) => gdd(root, "goal", "start", "--title", title, "--outcome", `${title} work`, "--success", `${title} work`, "--legacy-source", title, "--approved-by", "Test Approver", "--now", at(minute)).goal_id;
  return { root, goal, id, enroll };
}

// verifies: B-700d3fde
test("a branch that already reconciled the session merges again with no person in each direction after the other side resumed", () => {
  const { root, goal, id, enroll } = sessionRepository("session-reconcile-again-");
  git(root, "checkout", "--quiet", "-b", "side");
  const goals = [goal, enroll("Side one", 1)];
  commitAll(root, "side one");
  git(root, "checkout", "--quiet", "main");
  goals.push(enroll("Main one", 2));
  commitAll(root, "main one");
  git(root, "checkout", "--quiet", "side");
  mergeAndReconcile(root, id, "main", at(10));
  commitAll(root, "merge main into side");
  // Both advance: main resumes a new stretch and enrolls; the side, holding its reconciliation, enrolls again.
  git(root, "checkout", "--quiet", "main");
  assert.equal(gdd(root, "session", "resume", "--session", id, "--approved-by", "Main human", "--now", at(20)).ok, true);
  goals.push(enroll("Main two", 21));
  commitAll(root, "main two");
  git(root, "checkout", "--quiet", "side");
  goals.push(enroll("Side two", 22));
  commitAll(root, "side two");
  const mainLast = journalAt(root, "main").at(-1).payload.record;
  assert.equal(mainLast.stretch, 2);
  for (const [here, there] of [["main", "side"], ["side", "main"]]) {
    git(root, "checkout", "--quiet", here);
    const { sides, after } = mergeAndReconcile(root, id, there, at(30));
    assert.ok(sides.some((side) => side.slice(1).some((event) => event.type === "session.reconciled")), "one side holds an earlier reconciliation");
    holdsEachOnce(after, ...sides);
    const main = journalAt(root, "main");
    assert.deepEqual(after.slice(0, main.length), main, "the side that resumed keeps its ids");
    const record = snapshotOf({ root }, id);
    assert.deepEqual({ ...record, goal_ids: null, recorded_at: null }, { ...mainLast, goal_ids: null, recorded_at: null }, "no time or authority is granted");
    for (const item of goals) assert.ok(record.goal_ids.includes(item), `${here} ${item}`);
    const status = gdd(root, "session", "status", "--session", id, "--now", at(30));
    assert.equal(status.timing, "known", JSON.stringify(status));
    assert.equal(status.remaining_ms, 3600000 - (Date.parse(at(30)) - Date.parse(at(20))));
    assert.equal(gdd(root, "work", "add", "--goal", goal, "--title", `After ${here}`, "--capability", "implement", "--now", at(31)).ok, true);
    if (here === "main") { assert.equal(git(root, "reset", "--hard", "--quiet").status, 0); git(root, "clean", "-fdq"); }
    else commitAll(root, "merge main into side again");
  }
});

// verifies: B-700d3fde
test("three branches forked from one trunk commit land in turn with no person and every distinct event is held once", () => {
  const { root, goal, id, enroll } = sessionRepository("session-reconcile-three-");
  for (const branch of ["a", "b", "c"]) git(root, "branch", branch);
  const goals = [goal];
  git(root, "checkout", "--quiet", "a");
  goals.push(enroll("Branch A", 1));
  commitAll(root, "a");
  git(root, "checkout", "--quiet", "b");
  assert.equal(gdd(root, "session", "resume", "--session", id, "--approved-by", "B human", "--now", at(2)).ok, true);
  goals.push(enroll("Branch B", 3));
  commitAll(root, "b");
  git(root, "checkout", "--quiet", "c");
  goals.push(enroll("Branch C", 4));
  commitAll(root, "c");
  const seen = ["a", "b", "c"].map((branch) => journalAt(root, branch));
  git(root, "checkout", "--quiet", "main");
  assert.equal(git(root, "merge", "--no-ff", "--no-edit", "a").status, 0);
  // c catches up with the trunk and keeps prior IDs intact while preserving A's content-derived enrollment ID.
  git(root, "checkout", "--quiet", "c");
  mergeAndReconcile(root, id, "main", at(10));
  commitAll(root, "c catches up");
  const enrolledA = (events) => events.find((event) => event.type === "session.updated" && event.payload.record.goal_ids.includes(goals[1]));
  assert.equal(enrolledA(journalAt(root, "c")).id, enrolledA(journalAt(root, "main")).id);
  seen.push(journalAt(root, "c"));
  git(root, "checkout", "--quiet", "main");
  const landedB = mergeAndReconcile(root, id, "b", at(15));
  holdsEachOnce(landedB.after, ...landedB.sides);
  commitAll(root, "land b");
  seen.push(journalAt(root, "main"));
  // The trunk now holds b's resume past the history it shares line for line with c, and A's enrollment under a third id.
  const landedC = mergeAndReconcile(root, id, "c", at(20));
  assert.ok(landedC.sides[0].some((event) => event.type === "session.resumed"));
  holdsEachOnce(landedC.after, ...seen);
  commitAll(root, "land c");
  const record = snapshotOf({ root }, id);
  assert.equal(record.stretch, 2);
  assert.equal(record.approved_by, "B human");
  for (const item of goals) assert.ok(record.goal_ids.includes(item), item);
  const status = gdd(root, "session", "status", "--session", id, "--now", at(21));
  assert.equal(status.timing, "known", JSON.stringify(status));
  assert.equal(gdd(root, "work", "add", "--goal", goal, "--title", "After landing", "--capability", "implement", "--now", at(21)).ok, true);
});

// verifies: B-700d3fde
test("two branches that each reconciled the session on their own merge again with no person in each direction", () => {
  const { root, goal, id, enroll } = sessionRepository("session-reconcile-both-");
  for (const branch of ["side", "other"]) git(root, "branch", branch);
  const goals = [goal];
  git(root, "checkout", "--quiet", "side");
  goals.push(enroll("Side one", 1));
  commitAll(root, "side one");
  git(root, "checkout", "--quiet", "other");
  goals.push(enroll("Other one", 2));
  commitAll(root, "other one");
  git(root, "checkout", "--quiet", "main");
  goals.push(enroll("Main one", 3));
  commitAll(root, "main one");
  git(root, "branch", "main-before");
  // The side reconciles with main as it stood then; main later reconciles with another branch.
  git(root, "checkout", "--quiet", "side");
  mergeAndReconcile(root, id, "main-before", at(10));
  commitAll(root, "side catches up");
  goals.push(enroll("Side two", 11));
  commitAll(root, "side two");
  git(root, "checkout", "--quiet", "main");
  mergeAndReconcile(root, id, "other", at(12));
  commitAll(root, "land other");
  goals.push(enroll("Main two", 13));
  commitAll(root, "main two");
  const before = snapshotOf({ root }, id);
  for (const [here, there] of [["main", "side"], ["side", "main"]]) {
    git(root, "checkout", "--quiet", here);
    const { sides, after } = mergeAndReconcile(root, id, there, at(30));
    for (const side of sides) assert.ok(side.slice(1).some((event) => event.type === "session.reconciled"), "each side holds its own reconciliation");
    holdsEachOnce(after, ...sides);
    const record = snapshotOf({ root }, id);
    assert.deepEqual({ ...record, goal_ids: null, recorded_at: null }, { ...before, goal_ids: null, recorded_at: null }, "no time or authority is granted");
    for (const item of goals) assert.ok(record.goal_ids.includes(item), `${here} ${item}`);
    assert.equal(gdd(root, "session", "status", "--session", id, "--now", at(30)).timing, "known");
    assert.equal(git(root, "reset", "--hard", "--quiet").status, 0);
    git(root, "clean", "-fdq");
  }
});

// verifies: B-700d3fde, B-da39e2e2
test("a longer branch that lands on a trunk holding an out-of-order replay keeps the clock known in each direction", () => {
  const { root, goal, id, enroll } = sessionRepository("session-reconcile-nested-");
  for (const branch of ["a", "b", "c"]) git(root, "branch", branch);
  const goals = [goal];
  git(root, "checkout", "--quiet", "a");
  goals.push(enroll("Branch A", 5));
  commitAll(root, "a");
  git(root, "checkout", "--quiet", "b");
  goals.push(enroll("Branch B", 1));
  commitAll(root, "b");
  git(root, "checkout", "--quiet", "c");
  for (const [title, minute] of [["C one", 2], ["C two", 3], ["C three", 4], ["C four", 6]]) goals.push(enroll(title, minute));
  commitAll(root, "c");
  git(root, "checkout", "--quiet", "main");
  assert.equal(git(root, "merge", "--no-ff", "--no-edit", "a").status, 0);
  // The trunk replays b's enrollment, which is older than a's, after a's.
  mergeAndReconcile(root, id, "b", at(10));
  commitAll(root, "land b");
  for (const [here, there] of [["main", "c"], ["c", "main"]]) {
    git(root, "checkout", "--quiet", here);
    const { sides, after } = mergeAndReconcile(root, id, there, at(20));
    holdsEachOnce(after, ...sides);
    const record = snapshotOf({ root }, id);
    for (const item of goals) assert.ok(record.goal_ids.includes(item), `${here} ${item}`);
    const status = gdd(root, "session", "status", "--session", id, "--now", at(21));
    assert.equal(status.timing, "known", `${here} ${JSON.stringify(status)}`);
    assert.equal(status.remaining_ms, 3600000 - (Date.parse(at(21)) - Date.parse(T0)));
    assert.equal(gdd(root, "work", "add", "--goal", goal, "--title", `After ${here}`, "--capability", "implement", "--now", at(21)).ok, true);
    assert.equal(git(root, "reset", "--hard", "--quiet").status, 0);
    git(root, "clean", "-fdq");
  }
  // The trunk lands c, then c continues and catches up again: the trunk's nested replay is now a copy of a copy.
  git(root, "checkout", "--quiet", "main");
  mergeAndReconcile(root, id, "c", at(20));
  commitAll(root, "land c");
  goals.push(enroll("Main after", 22));
  commitAll(root, "main after");
  git(root, "checkout", "--quiet", "c");
  for (const [title, minute] of [["C late", 23], ["C later", 24], ["C latest", 25], ["C last", 26], ["C final", 27], ["C extra", 28], ["C done", 29]]) goals.push(enroll(title, minute));
  commitAll(root, "c late");
  const { after, sides } = mergeAndReconcile(root, id, "main", at(30));
  assert.ok(sides[0].length > sides[1].length, "the branch's journal is longer");
  holdsEachOnce(after, ...sides);
  for (const item of goals) assert.ok(snapshotOf({ root }, id).goal_ids.includes(item), item);
  const status = gdd(root, "session", "status", "--session", id, "--now", at(31));
  assert.equal(status.timing, "known", JSON.stringify(status));
});

/** Append a finished bounded action to the checked-out branch's journal: its admission, then its completion. */
function finishedAction(root, id, goal, admitMinute, finishMinute) {
  const journal = join(root, JOURNAL);
  const existing = readFileSync(journal, "utf8").trim().split("\n").map(JSON.parse);
  const last = existing.at(-1);
  const action = { id: `ACTION-${admitMinute}`, goal_id: goal, started_at: at(admitMinute), owner_pid: 999999, command: "run", delegated: false };
  const admitted = { ...last.payload.record, recorded_at: at(admitMinute), active_action: action };
  const finished = { ...admitted, recorded_at: at(finishMinute), active_action: null };
  const make = (prior, minute, result, record) => appendSyntheticEvent(journal, { ...last, timestamp: at(minute), operation_id: `op-action-${minute}`, type: "session.updated", payload: { intent: `action ${minute}`, result, record } }, prior);
  const first = make(existing, admitMinute, { active_action: action }, admitted);
  const second = make([...existing, first], finishMinute, { finished_action: action }, finished);
  writeFileSync(journal, `${readFileSync(journal, "utf8")}${JSON.stringify(first)}\n${JSON.stringify(second)}\n`);
  writeFileSync(join(root, ".gdd/sessions", id, "session.json"), `${JSON.stringify(finished, null, 2)}\n`);
}

/** The trunk records one event, lands a short branch by replay, a longer branch that replaces it, then a still longer one. */
function landsThreeInTurn({ actionFirst = false, trunkMergesIn = false } = {}) {
  const { root, goal, id, enroll } = sessionRepository("session-reconcile-deep-");
  for (const branch of ["b", "c", "d"]) git(root, "branch", branch);
  const goals = [goal];
  goals.push(enroll("Main one", 1));
  commitAll(root, "main one");
  git(root, "checkout", "--quiet", "b");
  goals.push(enroll("Branch B", 2));
  commitAll(root, "b");
  // c's third event has the id b's replayed enrollment took on the trunk: an admission, or with actionFirst a completion.
  git(root, "checkout", "--quiet", "c");
  if (actionFirst) finishedAction(root, id, goal, 3, 4);
  else { goals.push(enroll("C one", 3)); finishedAction(root, id, goal, 4, 5); }
  for (const [title, minute] of [["C two", 6], ["C three", 7], ["C four", 8]].slice(actionFirst ? 0 : 1)) goals.push(enroll(title, minute));
  commitAll(root, "c");
  git(root, "checkout", "--quiet", "d");
  for (let minute = 11; minute <= 20; minute += 1) goals.push(enroll(`D ${minute}`, minute));
  commitAll(root, "d");
  git(root, "checkout", "--quiet", "main");
  mergeAndReconcile(root, id, "b", at(30));
  commitAll(root, "land b");
  const landedC = mergeAndReconcile(root, id, "c", at(31));
  assert.ok(landedC.sides[1].length > landedC.sides[0].length, "c replaces the trunk's history");
  assert.equal(landedC.after[2].type, "session.updated");
  assert.equal(landedC.after[2].payload.result[actionFirst ? "finished_action" : "active_action"]?.id, actionFirst ? "ACTION-3" : "ACTION-4");
  commitAll(root, "land c");
  git(root, "checkout", "--quiet", trunkMergesIn ? "d" : "main");
  const landedD = mergeAndReconcile(root, id, trunkMergesIn ? "main" : "d", at(32));
  holdsEachOnce(landedD.after, ...landedD.sides);
  const record = snapshotOf({ root }, id);
  for (const item of goals) assert.ok(record.goal_ids.includes(item), item);
  assert.equal(record.active_action, null);
  const status = gdd(root, "session", "status", "--session", id, "--now", at(33));
  assert.equal(status.timing, "known", JSON.stringify(status));
  assert.equal(status.remaining_ms, 3600000 - (Date.parse(at(33)) - Date.parse(T0)));
  assert.equal(gdd(root, "work", "add", "--goal", goal, "--title", "After landing", "--capability", "implement", "--now", at(33)).ok, true);
}

// verifies: B-700d3fde, B-da39e2e2
test("a copy of a copy is read only in its own journal's ids when the trunk lands a short branch, a longer one and a still longer one", () => landsThreeInTurn());

// verifies: B-700d3fde, B-da39e2e2
test("a copy of a copy is read only in its own journal's ids when the still longer branch merges in a trunk that landed a short branch and a longer one", () => landsThreeInTurn({ trunkMergesIn: true }));

// verifies: B-700d3fde, B-da39e2e2
test("a copy of a copy is read only in its own journal's ids when the trunk lands three branches in turn and the colliding replayed event is a completion", () => landsThreeInTurn({ actionFirst: true }));

// verifies: B-700d3fde, B-fc03ce58
test("reconciliation ignores gitignored leftover local session folders outside --from sources while archiving and cleaning retired source sessions", () => {
  // 1. Same-session merge with an untracked gitignored leftover from an unmerged side branch auto-replays via both session reconcile and reconcile --all.
  const root = fixtureDir("session-reconcile-leftover-");
  git(root, "init", "--quiet", "--initial-branch=main");
  assert.equal(gdd(root, "init").ok, true);
  installMergeBoundary(root);
  const g0 = gdd(root, "goal", "start", "--title", "Base", "--outcome", "It works", "--success", "It works", "--legacy-source", "reconcile leftover", "--approved-by", "Test Approver").goal_id;
  commitAll(root, "base");

  git(root, "checkout", "--quiet", "-b", "unmerged-side");
  const leftoverId = gdd(root, "session", "start", "--goal", g0, "--interval-seconds", "3600", "--approved-by", "Side human", "--now", T0).event.session_id;
  commitAll(root, "side session");

  git(root, "checkout", "--quiet", "main");
  const leftoverSnap = join(root, ".gdd/sessions", leftoverId, "session.json");
  assert.equal(existsSync(leftoverSnap), true, "gitignored leftover from side branch remains on disk");
  const s1 = gdd(root, "session", "start", "--goal", g0, "--interval-seconds", "3600", "--approved-by", "Main human", "--now", T1).event.session_id;
  assert.notEqual(leftoverId, s1);
  commitAll(root, "main session");

  git(root, "checkout", "--quiet", "-b", "b1");
  const g1 = gdd(root, "goal", "start", "--title", "B1 goal", "--outcome", "B1 work is done", "--success", "B1 passes cleanly", "--legacy-source", "b1 fixture", "--approved-by", "Main human", "--now", "2026-11-01T10:10:00.000Z").goal_id;
  assert.ok(g1);
  commitAll(root, "b1");
  git(root, "checkout", "--quiet", "main");
  git(root, "checkout", "--quiet", "-b", "b2");
  const g2 = gdd(root, "goal", "start", "--title", "B2 goal", "--outcome", "B2 work is done", "--success", "B2 passes cleanly", "--legacy-source", "b2 fixture", "--approved-by", "Main human", "--now", "2026-11-01T10:15:00.000Z").goal_id;
  assert.ok(g2);
  commitAll(root, "b2");

  git(root, "checkout", "--quiet", "b1");
  git(root, "merge", "--no-commit", "b2");
  const copy = fixtureDir("session-reconcile-leftover-all-");
  cpSync(root, copy, { recursive: true });
  try {
    const direct = gdd(root, "session", "reconcile", "--select", s1, "--from", "HEAD", "--from", "MERGE_HEAD", "--now", LATER);
    assert.equal(direct.ok, true, JSON.stringify(direct));
    assert.deepEqual(direct.reconciliation.retired_sessions, []);
    assert.equal(existsSync(leftoverSnap), true);
    assert.deepEqual(snapshotOf({ root }, s1).goal_ids.sort(), [g0, g1, g2].sort());

    const unified = gdd(copy, "reconcile", "--all", "--now", LATER);
    assert.equal(unified.ok, true, JSON.stringify(unified));
    assert.equal(unified.applied, true);
    assert.equal(existsSync(join(copy, ".gdd/sessions", leftoverId, "session.json")), true);
    assert.deepEqual(snapshotOf({ root: copy }, s1).goal_ids.sort(), [g0, g1, g2].sort());
  } finally { rmSync(copy, { recursive: true, force: true }); }

  // 2. Two-session human-approved reconcile ignores gitignored leftover not in --from sources and leaves it untouched.
  const two = merged();
  resolveToMain(two);
  installMergeBoundary(two.root);
  const orphanId = "SESSION-cccccccccccccccccccccccc";
  const orphanDir = join(two.root, ".gdd/sessions", orphanId);
  mkdirSync(orphanDir, { recursive: true });
  const praiseBytes = readFileSync(join(two.root, ".gdd/sessions", two.praise, "session.json"), "utf8");
  writeFileSync(join(orphanDir, "session.json"), praiseBytes.replaceAll(two.praise, orphanId));
  const twoRes = reconcile(two);
  assert.equal(twoRes.ok, true, JSON.stringify(twoRes));
  assert.deepEqual(twoRes.reconciliation.retired_sessions, [two.main]);
  assert.equal(existsSync(join(orphanDir, "session.json")), true);

  // 3. Retired gitignored source session whose events are absent from HEAD's resolved journal is still archived and removed via --from sources.
  const srcRoot = fixtureDir("session-reconcile-retired-gitignored-");
  git(srcRoot, "init", "--quiet", "--initial-branch=main");
  assert.equal(gdd(srcRoot, "init").ok, true);
  installMergeBoundary(srcRoot);
  const gSrc = gdd(srcRoot, "goal", "start", "--title", "Src", "--outcome", "It merges", "--success", "It merges", "--legacy-source", "retired gitignored", "--approved-by", "Test Approver").goal_id;
  commitAll(srcRoot, "base");
  git(srcRoot, "checkout", "--quiet", "-b", "praise");
  const praiseId = gdd(srcRoot, "session", "start", "--goal", gSrc, "--interval-seconds", "3600", "--approved-by", "Praise human", "--now", T0).event.session_id;
  commitAll(srcRoot, "praise");
  git(srcRoot, "checkout", "--quiet", "main");
  const mainId = gdd(srcRoot, "session", "start", "--goal", gSrc, "--interval-seconds", "7200", "--approved-by", "Main human", "--now", T1).event.session_id;
  commitAll(srcRoot, "main");
  git(srcRoot, "merge", "--no-commit", "praise");
  const srcView = { root: srcRoot, journal: join(srcRoot, JOURNAL) };
  resolveToMain(srcView);
  assert.equal(existsSync(join(srcRoot, ".gdd/sessions", praiseId, "session.json")), true);
  const retRes = gdd(srcRoot, "session", "reconcile", "--select", mainId, "--from", "HEAD", "--from", "MERGE_HEAD", "--approved-by", "Rodney", "--now", LATER);
  assert.equal(retRes.ok, true, JSON.stringify(retRes));
  assert.deepEqual(retRes.reconciliation.retired_sessions, [praiseId]);
  assert.equal(existsSync(join(srcRoot, ".gdd/sessions", praiseId)), false);
});

// verifies: B-700d3fde, B-ce803824
test("finishReconciliation refuses malformed IDs, non-array retired_sessions, escaping archives, and symlinked session paths", () => {
  const ws = fixtureDir("gdd-reconcile-contain-ws-");
  const outside = fixtureDir("gdd-reconcile-contain-out-");
  const marker = join(outside, "keep.txt");
  writeFileSync(marker, "do-not-delete\n");
  mkdirSync(join(ws, ".gdd/sessions/reconciled/REC-0001/snapshots"), { recursive: true });

  const validSelected = "SESSION-111111111111111111111111";
  const validRetired = "SESSION-222222222222222222222222";
  const validArchive = ".gdd/sessions/reconciled/REC-0001";
  const baseEvent = (overrides = {}) => ({
    session_id: validSelected,
    payload: {
      record: { schema_version: "1.0", id: validSelected },
      result: {
        reconciliation: {
          id: "REC-0001",
          archive: validArchive,
          selected_session: validSelected,
          retired_sessions: [],
          ...overrides.reconciliation,
        },
      },
      ...overrides.payload,
    },
    ...overrides.event,
  });

  // 1. Malformed event.session_id refuses before writing snapshot.
  assert.throws(
    () => finishReconciliation({ workspace: ws }, baseEvent({ event: { session_id: "../outside" } })),
    (err) => err?.code === "session_journal_malformed",
  );
  assert.equal(existsSync(join(ws, ".gdd/outside/session.json")), false);

  // 2. Non-array retired_sessions and path-traversal retired_sessions entries refuse.
  assert.throws(
    () => finishReconciliation({ workspace: ws }, baseEvent({ reconciliation: { retired_sessions: "../outside" } })),
    (err) => err?.code === "session_journal_malformed",
  );
  for (const badId of ["../outside", "SESSION-short", "SESSION-ZZZZZZZZZZZZZZZZZZZZZZZZ"]) {
    assert.throws(
      () => finishReconciliation({ workspace: ws }, baseEvent({ reconciliation: { retired_sessions: [badId] } })),
      (err) => err?.code === "session_journal_malformed",
    );
  }
  assert.equal(existsSync(join(ws, ".gdd/sessions", validSelected, "session.json")), false);

  // 3. Escaping or non-relative archive refuses before writing snapshot or deleting retired dir.
  for (const badArchive of ["../../outside", "/tmp/evil", "C:\\evil", "", ".gdd/sessions/../escape"]) {
    assert.throws(
      () => finishReconciliation({ workspace: ws }, baseEvent({ reconciliation: { archive: badArchive, retired_sessions: [validRetired] } })),
      (err) => err?.code === "session_journal_malformed",
    );
  }

  // 4. Symlinked retired session directory refuses without writing snapshot or deleting target contents.
  const linkDir = join(ws, ".gdd/sessions", validRetired);
  symlinkSync(outside, linkDir, process.platform === "win32" ? "junction" : "dir");
  assert.throws(
    () => finishReconciliation({ workspace: ws }, baseEvent({ reconciliation: { retired_sessions: [validRetired] } })),
    (err) => err?.code === "session_journal_malformed",
  );
  assert.equal(existsSync(join(ws, ".gdd/sessions", validSelected, "session.json")), false);
  assert.equal(readFileSync(marker, "utf8"), "do-not-delete\n");

  // 5. Validation runs upfront across all retired_sessions[] before any snapshot write or earlier deletion.
  const ws2 = fixtureDir("gdd-reconcile-atomic-ws-");
  const validRetired1 = "SESSION-333333333333333333333333";
  const validRetired2 = "SESSION-444444444444444444444444";
  const snap1Bytes = JSON.stringify({ schema_version: "1.0", id: validRetired1 }) + "\n";
  const snap1Sha = createHash("sha256").update(snap1Bytes, "utf8").digest("hex");
  mkdirSync(join(ws2, ".gdd/sessions", validRetired1), { recursive: true });
  writeFileSync(join(ws2, ".gdd/sessions", validRetired1, "session.json"), snap1Bytes);
  mkdirSync(join(ws2, validArchive, "snapshots", validRetired1), { recursive: true });
  writeFileSync(join(ws2, validArchive, "snapshots", validRetired1, `${snap1Sha}.json`), snap1Bytes);
  mkdirSync(join(ws2, ".gdd/sessions", validRetired2), { recursive: true });
  writeFileSync(join(ws2, ".gdd/sessions", validRetired2, "session.json"), "{\"schema_version\":\"1.0\"}\n");
  assert.throws(
    () => finishReconciliation({ workspace: ws2 }, baseEvent({ reconciliation: { retired_sessions: [validRetired1, validRetired2] } })),
    (err) => err?.code === "session_journal_malformed",
  );
  assert.equal(existsSync(join(ws2, ".gdd/sessions", validSelected, "session.json")), false);
  assert.equal(existsSync(join(ws2, ".gdd/sessions", validRetired1, "session.json")), true);
});

const PROCESS_ROOT = fileURLToPath(new URL("..", import.meta.url));

function appendSignedEvent(journalPath, body) {
  const existing = readFileSync(journalPath, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
  const event = appendSyntheticEvent(journalPath, body, existing);
  writeFileSync(journalPath, [...existing, event].map((item) => JSON.stringify(item)).join("\n") + "\n");
  return event;
}

function writeSnapshotFromLastEvent(root, sessionId) {
  const list = readFileSync(join(root, JOURNAL), "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
  const last = list.findLast((ev) => ev.session_id === sessionId);
  assert.ok(last);
  writeFileSync(join(root, ".gdd/sessions", sessionId, "session.json"), JSON.stringify(last.payload.record, null, 2) + "\n");
  return last;
}

function setupDivergedAutonomousBranches() {
  const root = fixtureDir("session-auto-cont-");
  git(root, "init", "--quiet", "--initial-branch=main");
  assert.equal(gdd(root, "init").ok, true);
  installMergeBoundary(root);
  const g0 = gdd(root, "goal", "start", "--title", "Base", "--outcome", "It works", "--success", "It works", "--legacy-source", "auto-cont", "--approved-by", "Test Approver").goal_id;
  assert.equal(gdd(root, "evidence", "record", "--goal", g0, "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "Verified", "--now", "2026-11-01T10:01:00.000Z").ok, true);
  const s = gdd(root, "session", "start", "--goal", g0, "--interval-seconds", "3600", "--approved-by", "Rodney", "--now", "2026-11-01T10:00:00.000Z").event.session_id;
  commitAll(root, "common stretch 1");

  // Branch A: earlier continuation (stretch 2 at 11:06Z), plus work action, plus later enters checkpoint_wait at 12:10Z.
  git(root, "checkout", "--quiet", "-b", "branch-a");
  assert.equal(gdd(root, "session", "report", "--session", s, "--now", "2026-11-01T11:05:00.000Z").ok, true);
  assert.equal(gdd(root, "session", "continue", "--session", s, "--actor", "agent-a", "--now", "2026-11-01T11:06:00.000Z").ok, true);
  const gA = gdd(root, "goal", "start", "--title", "Branch A goal", "--outcome", "A works", "--success", "A passes", "--legacy-source", "a", "--approved-by", "Rodney", "--now", "2026-11-01T11:10:00.000Z").goal_id;
  assert.equal(gdd(root, "evidence", "record", "--goal", gA, "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "Verified", "--now", "2026-11-01T11:11:00.000Z").ok, true);
  // Real completed action on winning Branch A overlapping losing Branch B's completed action ACT-B1 [11:25Z, 12:15Z].
  const aLast = JSON.parse(readFileSync(join(root, JOURNAL), "utf8").trim().split("\n").at(-1));
  const actA = { id: "ACT-A1", goal_id: gA, command: "run", role: "coder", delegated: true, started_at: "2026-11-01T11:30:00.000Z" };
  appendSignedEvent(join(root, JOURNAL), {
    schema_version: "1.0", type: "session.updated", timestamp: "2026-11-01T11:30:00.000Z", actor: "agent-a", operation_id: "op-act-a-admit", session_id: s,
    payload: { intent: "action admit", result: { active_action: actA }, record: { ...aLast.payload.record, active_action: actA, recorded_at: "2026-11-01T11:30:00.000Z" } },
  });
  const aAdmit = JSON.parse(readFileSync(join(root, JOURNAL), "utf8").trim().split("\n").at(-1));
  appendSignedEvent(join(root, JOURNAL), {
    schema_version: "1.0", type: "session.updated", timestamp: "2026-11-01T11:40:00.000Z", actor: "agent-a", operation_id: "op-act-a-finish", session_id: s,
    payload: { intent: "action finish", result: { finished_action: actA }, record: { ...aAdmit.payload.record, active_action: null, recorded_at: "2026-11-01T11:40:00.000Z" } },
  });
  writeSnapshotFromLastEvent(root, s);
  commitAll(root, "branch-a continued");

  // Branch B: later continuation (stretch 2 at 11:11Z) + completed action + checkpoint_wait on losing branch B at 12:20Z.
  git(root, "checkout", "--quiet", "main");
  git(root, "checkout", "--quiet", "-b", "branch-b");
  assert.equal(gdd(root, "session", "report", "--session", s, "--now", "2026-11-01T11:10:00.000Z").ok, true);
  assert.equal(gdd(root, "session", "continue", "--session", s, "--actor", "agent-b", "--now", "2026-11-01T11:11:00.000Z").ok, true);
  const gB = gdd(root, "goal", "start", "--title", "Branch B goal", "--outcome", "B works", "--success", "B passes", "--legacy-source", "b", "--approved-by", "Rodney", "--now", "2026-11-01T11:20:00.000Z").goal_id;
  assert.equal(gdd(root, "evidence", "record", "--goal", gB, "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "Verified", "--now", "2026-11-01T11:21:00.000Z").ok, true);
  // Real completed action on losing Branch B overlapping Branch A's winning timing [11:06Z, 12:26Z], followed by checkpoint_wait at 12:20Z.
  const bLast = JSON.parse(readFileSync(join(root, JOURNAL), "utf8").trim().split("\n").at(-1));
  const actB = { id: "ACT-B1", goal_id: gB, command: "run", role: "coder", delegated: true, started_at: "2026-11-01T11:25:00.000Z" };
  appendSignedEvent(join(root, JOURNAL), {
    schema_version: "1.0", type: "session.updated", timestamp: "2026-11-01T11:25:00.000Z", actor: "agent-b", operation_id: "op-act-b-admit", session_id: s,
    payload: { intent: "action admit", result: { active_action: actB }, record: { ...bLast.payload.record, active_action: actB, recorded_at: "2026-11-01T11:25:00.000Z" } },
  });
  const bAdmit = JSON.parse(readFileSync(join(root, JOURNAL), "utf8").trim().split("\n").at(-1));
  appendSignedEvent(join(root, JOURNAL), {
    schema_version: "1.0", type: "session.updated", timestamp: "2026-11-01T12:15:00.000Z", actor: "agent-b", operation_id: "op-act-b-finish", session_id: s,
    payload: { intent: "action finish", result: { finished_action: actB }, record: { ...bAdmit.payload.record, active_action: null, recorded_at: "2026-11-01T12:15:00.000Z" } },
  });
  writeSnapshotFromLastEvent(root, s);
  const repB = gdd(root, "session", "report", "--session", s, "--now", "2026-11-01T12:20:00.000Z");
  assert.equal(repB.ok, true, JSON.stringify(repB));
  commitAll(root, "branch-b continued, finished action, and reported");

  return { root, g0, gA, gB, s, journal: join(root, JOURNAL) };
}

// verifies: B-700d3fde, B-fc03ce58, B-4a415a3b
test("equal-stretch autonomous continuations auto-reconcile clock-conservatively and isolate losing wait/spans via both session reconcile and reconcile --all", () => {
  const f = setupDivergedAutonomousBranches();
  git(f.root, "checkout", "--quiet", "branch-a");
  // Add a closed person-routed decision wait [11:20Z, 12:10Z] on winning branch-a so losing ACT-B1 [11:25Z, 12:15Z] vs winning ACT-A1 [11:30Z, 11:40Z] discriminates human_wait_ms/elapsed_working_ms.
  const decReq = gdd(f.root, "decide", "request", "--goal", f.gA, "--trigger", "destructive_or_irreversible_effect", "--question", "Proceed with branch A cutover?", "--option", "proceed", "--option", "defer", "--now", "2026-11-01T11:20:00.000Z");
  assert.equal(decReq.ok, true, JSON.stringify(decReq));
  const decAns = gdd(f.root, "decide", "answer", "--goal", f.gA, "--node", decReq.event.payload.node_id, "--choice", "proceed", "--rationale", "Approved", "--approved-by", "Rodney", "--now", "2026-11-01T12:10:00.000Z");
  assert.equal(decAns.ok, true, JSON.stringify(decAns));
  commitAll(f.root, "branch-a closed person-routed decision wait");
  git(f.root, "merge", "--no-commit", "branch-b");

  const copy = fixtureDir("session-auto-cont-all-");
  cpSync(f.root, copy, { recursive: true });
  try {
    const res = gdd(f.root, "session", "reconcile", "--select", f.s, "--from", "HEAD", "--from", "MERGE_HEAD", "--now", "2026-11-01T12:25:00.000Z");
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal(res.reconciliation.approved_by, null);
    assert.equal(res.session.stretch, 2);
    assert.equal(res.session.started_at, "2026-11-01T11:06:00.000Z", "clock-conservative earlier stretch 2 wins");
    assert.equal(res.session.state, "running", "losing branch checkpoint_wait does not leak into winning running stretch");
    assert.deepEqual(res.event.payload.record.goal_ids.sort(), [f.g0, f.gA, f.gB].sort());
    assert.ok(res.reconciliation.replayed_events.length >= 3);

    const status = gdd(f.root, "session", "status", "--session", f.s, "--now", "2026-11-01T12:26:00.000Z");
    assert.equal(status.ok, true, JSON.stringify(status));
    assert.equal(status.timing, "known");
    assert.equal(status.state, "running");
    assert.equal(status.started_at, "2026-11-01T11:06:00.000Z");
    assert.equal(status.human_wait_ms, 2400000);
    assert.equal(status.elapsed_working_ms, 2400000);
    assert.equal(status.remaining_ms, 1200000);
    assert.equal(status.checkpoint_due, false);
    const report = gdd(f.root, "session", "report", "--session", f.s, "--now", "2026-11-01T12:46:00.000Z");
    assert.equal(report.ok, true, JSON.stringify(report));
    assert.equal(report.session.state, "checkpoint_wait");
    assert.equal(report.goals[0].checkpoint.timing, "known");
    assert.equal(report.goals[0].checkpoint.elapsed_working_ms, 3600000);
    assert.equal(report.goals[0].checkpoint.human_wait_ms, 2400000);
    assert.deepEqual(validateSessions(PROCESS_ROOT, f.root), []);
    commitAll(f.root, "reconciled ab equal-stretch");
    const auditA = gdd(f.root, "audit");
    assert.equal(auditA.ok, true, JSON.stringify(auditA));

    const allRes = gdd(copy, "reconcile", "--all", "--now", "2026-11-01T12:25:00.000Z");
    assert.equal(allRes.ok, true, JSON.stringify(allRes));
    assert.equal(allRes.applied, true);
    assert.deepEqual(allRes.unresolved, []);
    assert.equal(snapshotOf({ root: copy }, f.s).started_at, "2026-11-01T11:06:00.000Z");
    const copyStatus = gdd(copy, "session", "status", "--session", f.s, "--now", "2026-11-01T12:26:00.000Z");
    assert.equal(copyStatus.ok, true, JSON.stringify(copyStatus));
    assert.equal(copyStatus.human_wait_ms, 2400000);
    assert.equal(copyStatus.elapsed_working_ms, 2400000);
    assert.deepEqual(validateSessions(PROCESS_ROOT, copy), []);
    commitAll(copy, "reconciled ab via reconcile --all");
    const auditCopy = gdd(copy, "audit");
    assert.equal(auditCopy.ok, true, JSON.stringify(auditCopy));
    git(f.root, "checkout", "--quiet", "branch-a");
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
});

// verifies: B-700d3fde, B-fc03ce58, B-da39e2e2
test("unequal-stretch and 3-branch chained autonomous continuations auto-reconcile (including original_id lookup) and enforce earlier-stretch B-da39e2e2", () => {
  const f = setupDivergedAutonomousBranches();
  // Keep a separate clean clone for the nested 3-branch recon_ab under stretch-3 branch-c so branch-a stays clean.
  const nested = fixtureDir("session-auto-cont-nested-");
  cpSync(f.root, nested, { recursive: true });
  try {
    git(nested, "checkout", "--quiet", "branch-a");
    git(nested, "checkout", "--quiet", "-b", "branch-ab");
    git(nested, "merge", "--no-commit", "branch-b");
    const rab = gdd(nested, "session", "reconcile", "--select", f.s, "--from", "HEAD", "--from", "MERGE_HEAD", "--now", "2026-11-01T12:25:00.000Z");
    assert.equal(rab.ok, true, JSON.stringify(rab));
    commitAll(nested, "branch-ab reconciled stretch 2");

    // Branch C starts from main -> continues to stretch 2 -> continues to stretch 3, then reconciles nested branch-ab!
    git(nested, "checkout", "--quiet", "main");
    git(nested, "checkout", "--quiet", "-b", "branch-c");
    assert.equal(gdd(nested, "session", "report", "--session", f.s, "--now", "2026-11-01T11:12:00.000Z").ok, true);
    assert.equal(gdd(nested, "session", "continue", "--session", f.s, "--actor", "agent-c", "--now", "2026-11-01T11:13:00.000Z").ok, true);
    assert.equal(gdd(nested, "session", "report", "--session", f.s, "--now", "2026-11-01T12:14:00.000Z").ok, true);
    assert.equal(gdd(nested, "session", "continue", "--session", f.s, "--actor", "agent-c", "--now", "2026-11-01T12:15:00.000Z").ok, true);
    commitAll(nested, "branch-c stretch 3");
    git(nested, "merge", "--no-commit", "branch-ab");
    const rcab = gdd(nested, "session", "reconcile", "--select", f.s, "--from", "HEAD", "--from", "MERGE_HEAD", "--now", "2026-11-01T12:30:00.000Z");
    assert.equal(rcab.ok, true, JSON.stringify(rcab));
    assert.equal(rcab.session.stretch, 3);
    assert.equal(rcab.session.started_at, "2026-11-01T12:15:00.000Z");
    assert.equal(rcab.reconciliation.approved_by, null);
    assert.deepEqual(validateSessions(PROCESS_ROOT, nested), []);
  } finally {
    rmSync(nested, { recursive: true, force: true });
  }

  // Advance branch-a to stretch 3 directly and reconcile unequal-stretch branch-b to test earlier-stretch tampering.
  git(f.root, "checkout", "--quiet", "branch-a");
  assert.equal(gdd(f.root, "session", "report", "--session", f.s, "--now", "2026-11-01T12:07:00.000Z").ok, true);
  assert.equal(gdd(f.root, "session", "continue", "--session", f.s, "--actor", "agent-a", "--now", "2026-11-01T12:08:00.000Z").ok, true);
  commitAll(f.root, "branch-a stretch 3");

  // Reconcile branch-b (stretch 2, with completed stretch-2 action + checkpoint_wait) onto branch-a (stretch 3).
  git(f.root, "merge", "--no-commit", "branch-b");
  const r1 = gdd(f.root, "session", "reconcile", "--select", f.s, "--from", "HEAD", "--from", "MERGE_HEAD", "--now", "2026-11-01T12:25:00.000Z");
  assert.equal(r1.ok, true, JSON.stringify(r1));
  assert.equal(r1.session.stretch, 3);
  assert.equal(r1.session.started_at, "2026-11-01T12:08:00.000Z");
  assert.deepEqual(validateSessions(PROCESS_ROOT, f.root), []);
  commitAll(f.root, "reconciled ab at stretch 3");
  const statusUnequal = gdd(f.root, "session", "status", "--session", f.s, "--now", "2026-11-01T12:30:00.000Z");
  assert.equal(statusUnequal.ok, true, JSON.stringify(statusUnequal));
  assert.equal(statusUnequal.timing, "known");
  assert.equal(statusUnequal.state, "running");
  assert.equal(statusUnequal.elapsed_working_ms, 1320000);
  assert.equal(statusUnequal.human_wait_ms, 0);
  const auditUnequal = gdd(f.root, "audit");
  assert.equal(auditUnequal.ok, true, JSON.stringify(auditUnequal));

  // Tamper check on a copy: an earlier-stretch (stretch 2) replayed event postdating recon_1 must refuse session_time_unknown via session status (stretch !== null path too).
  const tampered = fixtureDir("session-auto-cont-tamper-");
  cpSync(f.root, tampered, { recursive: true });
  try {
    const lines = readFileSync(join(tampered, JOURNAL), "utf8").trim().split("\n").map((line) => JSON.parse(line));
    const reconEv = lines.at(-1);
    const replayedId = reconEv.payload.result.reconciliation.replayed_events.at(-1).id;
    const targetIdx = lines.findIndex((ev) => ev.id === replayedId);
    const futureTs = "2026-11-01T12:30:00.000Z";
    lines[targetIdx].timestamp = futureTs;
    lines[targetIdx].payload.record.recorded_at = futureTs;
    writeFileSync(join(tampered, JOURNAL), lines.map((item) => JSON.stringify(item)).join("\n") + "\n");
    const statusErr = gdd(tampered, "session", "status", "--session", f.s, "--now", "2026-11-01T12:35:00.000Z");
    assert.equal(statusErr.ok, true);
    assert.equal(statusErr.timing, "unknown");
    assert.equal(statusErr.reason, "session_time_unknown");
  } finally {
    rmSync(tampered, { recursive: true, force: true });
  }

  // Legacy sequential EVT-* original_id lookup in a 3-branch chained autonomous continuation merge.
  const leg = fixtureDir("session-legacy-orig-");
  git(leg, "init", "--quiet", "--initial-branch=main");
  assert.equal(gdd(leg, "init").ok, true);
  installMergeBoundary(leg);
  const gl = gdd(leg, "goal", "start", "--title", "Legacy", "--outcome", "Legacy works", "--success", "Legacy passes", "--legacy-source", "leg", "--approved-by", "Rodney").goal_id;
  const sl = gdd(leg, "session", "start", "--goal", gl, "--interval-seconds", "3600", "--approved-by", "Rodney", "--now", "2026-11-01T10:00:00.000Z").event.session_id;
  const jPath = join(leg, JOURNAL);
  const startEv = JSON.parse(readFileSync(jPath, "utf8").trim());
  startEv.id = "EVT-000001";
  writeFileSync(jPath, JSON.stringify(startEv) + "\n");
  commitAll(leg, "legacy start");

  git(leg, "checkout", "--quiet", "-b", "la");
  assert.equal(gdd(leg, "session", "report", "--session", sl, "--now", "2026-11-01T11:01:00.000Z").ok, true);
  assert.equal(gdd(leg, "session", "continue", "--session", sl, "--actor", "la", "--now", "2026-11-01T11:02:00.000Z").ok, true);
  commitAll(leg, "la cont");

  git(leg, "checkout", "--quiet", "main");
  git(leg, "checkout", "--quiet", "-b", "lb");
  assert.equal(gdd(leg, "session", "report", "--session", sl, "--now", "2026-11-01T11:05:00.000Z").ok, true);
  const lbRows = readFileSync(jPath, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  lbRows[1].id = "EVT-000002";
  writeFileSync(jPath, lbRows.map((x) => JSON.stringify(x)).join("\n") + "\n");
  assert.equal(gdd(leg, "session", "continue", "--session", sl, "--actor", "lb", "--now", "2026-11-01T11:06:00.000Z").ok, true);
  const lbRows2 = readFileSync(jPath, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  lbRows2[2].id = "EVT-000003";
  writeFileSync(jPath, lbRows2.map((x) => JSON.stringify(x)).join("\n") + "\n");
  commitAll(leg, "lb legacy cont");

  git(leg, "checkout", "--quiet", "la");
  git(leg, "checkout", "--quiet", "-b", "lab");
  git(leg, "merge", "--no-commit", "lb");
  const rlab = gdd(leg, "session", "reconcile", "--select", sl, "--from", "HEAD", "--from", "MERGE_HEAD", "--now", "2026-11-01T11:10:00.000Z");
  assert.equal(rlab.ok, true, JSON.stringify(rlab));
  assert.ok(rlab.reconciliation.replayed_events.some((ev) => ev.original_id === "EVT-000002"));
  commitAll(leg, "lab reconciled with renumbered EVT-000002");

  git(leg, "checkout", "--quiet", "main");
  git(leg, "checkout", "--quiet", "-b", "lc");
  assert.equal(gdd(leg, "session", "report", "--session", sl, "--now", "2026-11-01T11:08:00.000Z").ok, true);
  assert.equal(gdd(leg, "session", "continue", "--session", sl, "--actor", "lc", "--now", "2026-11-01T11:09:00.000Z").ok, true);
  assert.equal(gdd(leg, "session", "report", "--session", sl, "--now", "2026-11-01T12:10:00.000Z").ok, true);
  assert.equal(gdd(leg, "session", "continue", "--session", sl, "--actor", "lc", "--now", "2026-11-01T12:11:00.000Z").ok, true);
  commitAll(leg, "lc stretch 3");

  git(leg, "merge", "--no-commit", "lab");
  const rl3 = gdd(leg, "session", "reconcile", "--select", sl, "--from", "HEAD", "--from", "MERGE_HEAD", "--now", "2026-11-01T12:15:00.000Z");
  assert.equal(rl3.ok, true, JSON.stringify(rl3));
  assert.equal(rl3.session.stretch, 3);
  assert.deepEqual(validateSessions(PROCESS_ROOT, leg), []);
});

// verifies: B-700d3fde, B-fc03ce58
test("shared common-prefix report fork and mixed continuation-vs-wait divergence auto-reconcile, while wait-only fails closed", () => {
  const root = fixtureDir("session-prefix-report-");
  git(root, "init", "--quiet", "--initial-branch=main");
  assert.equal(gdd(root, "init").ok, true);
  installMergeBoundary(root);
  const g0 = gdd(root, "goal", "start", "--title", "Base", "--outcome", "It works", "--success", "It works", "--legacy-source", "shared-rep", "--approved-by", "Rodney").goal_id;
  const s = gdd(root, "session", "start", "--goal", g0, "--interval-seconds", "3600", "--approved-by", "Rodney", "--now", "2026-11-01T10:00:00.000Z").event.session_id;
  // Shared checkpoint_wait report already committed in common prefix!
  assert.equal(gdd(root, "session", "report", "--session", s, "--now", "2026-11-01T11:01:00.000Z").ok, true);
  commitAll(root, "common prefix reported");

  git(root, "checkout", "--quiet", "-b", "br-a");
  assert.equal(gdd(root, "session", "continue", "--session", s, "--actor", "a", "--now", "2026-11-01T11:02:00.000Z").ok, true);
  commitAll(root, "br-a continued");

  git(root, "checkout", "--quiet", "main");
  git(root, "checkout", "--quiet", "-b", "br-b");
  assert.equal(gdd(root, "session", "continue", "--session", s, "--actor", "b", "--now", "2026-11-01T11:04:00.000Z").ok, true);
  commitAll(root, "br-b continued");

  // Reconcile when losing br-b's replayKey begins directly with session.resumed (report in common prefix).
  git(root, "checkout", "--quiet", "br-a");
  git(root, "merge", "--no-commit", "br-b");
  const sharedRes = gdd(root, "session", "reconcile", "--select", s, "--from", "HEAD", "--from", "MERGE_HEAD", "--now", "2026-11-01T11:10:00.000Z");
  assert.equal(sharedRes.ok, true, JSON.stringify(sharedRes));
  assert.equal(sharedRes.session.started_at, "2026-11-01T11:02:00.000Z");
  assert.deepEqual(validateSessions(PROCESS_ROOT, root), []);

  // Wait-only divergence vs mixed continuation-vs-wait divergence.
  const mixRoot = fixtureDir("session-wait-mix-");
  git(mixRoot, "init", "--quiet", "--initial-branch=main");
  assert.equal(gdd(mixRoot, "init").ok, true);
  installMergeBoundary(mixRoot);
  const gm = gdd(mixRoot, "goal", "start", "--title", "Mix", "--outcome", "Mix works", "--success", "Mix passes", "--legacy-source", "mix", "--approved-by", "Rodney").goal_id;
  const sm = gdd(mixRoot, "session", "start", "--goal", gm, "--interval-seconds", "3600", "--approved-by", "Rodney", "--now", "2026-11-01T10:00:00.000Z").event.session_id;
  commitAll(mixRoot, "base");

  git(mixRoot, "checkout", "--quiet", "-b", "w1");
  assert.equal(gdd(mixRoot, "session", "report", "--session", sm, "--now", "2026-11-01T11:01:00.000Z").ok, true);
  commitAll(mixRoot, "w1 report only");

  git(mixRoot, "checkout", "--quiet", "main");
  git(mixRoot, "checkout", "--quiet", "-b", "w2");
  assert.equal(gdd(mixRoot, "session", "report", "--session", sm, "--now", "2026-11-01T11:02:00.000Z").ok, true);
  commitAll(mixRoot, "w2 report only");

  // Wait-only divergence must refuse without --approved-by.
  const waitOnlyErr = gdd(mixRoot, "session", "reconcile", "--select", sm, "--from", "w1", "--from", "w2", "--now", "2026-11-01T11:05:00.000Z");
  assert.equal(waitOnlyErr.ok, false);
  assert.ok(["session_history_forked", "human_authorization_required"].includes(waitOnlyErr.code), waitOnlyErr.code);

  // Once w1 runs session continue, mixed [report_1, continue_1] vs [report_2] selects w1 automatically!
  git(mixRoot, "checkout", "--quiet", "w1");
  assert.equal(gdd(mixRoot, "session", "continue", "--session", sm, "--actor", "w1", "--now", "2026-11-01T11:03:00.000Z").ok, true);
  commitAll(mixRoot, "w1 continued");
  git(mixRoot, "merge", "--no-commit", "w2");
  const mixedRes = gdd(mixRoot, "session", "reconcile", "--select", sm, "--from", "HEAD", "--from", "MERGE_HEAD", "--now", "2026-11-01T11:06:00.000Z");
  assert.equal(mixedRes.ok, true, JSON.stringify(mixedRes));
  assert.equal(mixedRes.session.stretch, 2);
  assert.equal(mixedRes.reconciliation.approved_by, null);
});

// verifies: B-700d3fde, B-fc03ce58
test("autonomous reconciliation fails closed on --select-from, human resume, checkpoint.configured, interval change, recovery_wait, safety wait, open/backdated actions, single-ref, and Rule 17 invalid continuation shapes", () => {
  const f = setupDivergedAutonomousBranches();
  const baseJournalBefore = readFileSync(f.journal, "utf8");

  // 1. Explicit --select-from without --approved-by refuses human_authorization_required.
  const selErr = gdd(f.root, "session", "reconcile", "--select", f.s, "--from", "branch-a", "--from", "branch-b", "--select-from", "branch-a", "--now", "2026-11-01T12:25:00.000Z");
  assert.equal(selErr.ok, false);
  assert.equal(selErr.code, "human_authorization_required");

  // 2. Single unique --from ref refuses session_reconcile_not_needed.
  const singleErr = gdd(f.root, "session", "reconcile", "--select", f.s, "--from", "HEAD", "--now", "2026-11-01T12:25:00.000Z");
  assert.equal(singleErr.ok, false);
  assert.equal(singleErr.code, "session_reconcile_not_needed");
  assert.equal(readFileSync(f.journal, "utf8"), baseJournalBefore);

  // Helper to clone repo onto a synthetic side branch from main with custom tail mutation.
  const checkTailRefusal = (mutateBranchFn, expectedCodes, label) => {
    const r = fixtureDir("session-fail-closed-");
    git(r, "init", "--quiet", "--initial-branch=main");
    assert.equal(gdd(r, "init").ok, true);
    installMergeBoundary(r);
    const gx = gdd(r, "goal", "start", "--title", "Base", "--outcome", "It works", "--success", "It works", "--legacy-source", "fc", "--approved-by", "Rodney").goal_id;
    const sx = gdd(r, "session", "start", "--goal", gx, "--interval-seconds", "3600", "--approved-by", "Rodney", "--now", "2026-11-01T10:00:00.000Z").event.session_id;
    commitAll(r, "common");

    git(r, "checkout", "--quiet", "-b", "a");
    assert.equal(gdd(r, "session", "report", "--session", sx, "--now", "2026-11-01T11:01:00.000Z").ok, true);
    assert.equal(gdd(r, "session", "continue", "--session", sx, "--actor", "a", "--now", "2026-11-01T11:02:00.000Z").ok, true);
    commitAll(r, "a ok");

    git(r, "checkout", "--quiet", "main");
    git(r, "checkout", "--quiet", "-b", "b");
    mutateBranchFn({ r, gx, sx, journal: join(r, JOURNAL) });
    commitAll(r, `b ${label}`);

    git(r, "checkout", "--quiet", "a");
    git(r, "merge", "--no-commit", "b");
    const jBefore = readFileSync(join(r, JOURNAL), "utf8");
    const res = gdd(r, "session", "reconcile", "--select", sx, "--from", "HEAD", "--from", "MERGE_HEAD", "--now", "2026-11-01T11:30:00.000Z");
    assert.equal(res.ok, false, `${label}: expected failure but got ok: ${JSON.stringify(res)}`);
    assert.ok(expectedCodes.includes(res.code), `${label}: got ${res.code}, expected one of ${expectedCodes.join(",")}`);
    assert.equal(readFileSync(join(r, JOURNAL), "utf8"), jBefore, `${label}: failed reconcile must not mutate journal`);
  };

  // Human session resume on branch B.
  checkTailRefusal(({ r, sx }) => {
    assert.equal(gdd(r, "session", "resume", "--session", sx, "--approved-by", "Rodney", "--now", "2026-11-01T11:05:00.000Z").ok, true);
  }, ["human_authorization_required", "session_history_forked"], "human resume");

  // Interval change on branch B.
  checkTailRefusal(({ r, sx }) => {
    assert.equal(gdd(r, "session", "resume", "--session", sx, "--interval-seconds", "1800", "--approved-by", "Rodney", "--now", "2026-11-01T11:05:00.000Z").ok, true);
  }, ["human_authorization_required", "session_history_forked"], "interval change");

  // checkpoint.configured (session_id: null) in unfiltered tail.
  checkTailRefusal(({ r, sx }) => {
    assert.equal(gdd(r, "checkpoint", "configure", "--interval-seconds", "1800", "--approved-by", "Rodney", "--now", "2026-11-01T11:01:00.000Z").ok, true);
    assert.equal(gdd(r, "session", "report", "--session", sx, "--now", "2026-11-01T11:02:00.000Z").ok, true);
    assert.equal(gdd(r, "session", "continue", "--session", sx, "--actor", "b", "--now", "2026-11-01T11:03:00.000Z").ok, true);
  }, ["human_authorization_required", "session_history_forked"], "checkpoint.configured in tail");

  // recovery_wait in diverged tail.
  checkTailRefusal(({ r, sx, journal }) => {
    const rep = gdd(r, "session", "report", "--session", sx, "--now", "2026-11-01T11:03:00.000Z");
    assert.equal(rep.ok, true);
    const last = JSON.parse(readFileSync(journal, "utf8").trim().split("\n").at(-1));
    appendSignedEvent(journal, {
      schema_version: "1.0", type: "session.updated", timestamp: "2026-11-01T11:04:00.000Z", actor: "b", operation_id: "op-recov-test-1", session_id: sx,
      payload: {
        intent: "session recovery",
        result: { recovered: true },
        record: { ...last.payload.record, state: "recovery_wait", started_at: null, waits: [], recorded_at: "2026-11-01T11:04:00.000Z" },
      },
    });
    writeSnapshotFromLastEvent(r, sx);
  }, ["human_authorization_required", "session_history_forked"], "recovery_wait in tail");

  // safety wait in diverged tail.
  checkTailRefusal(({ r, sx, journal }) => {
    const last = JSON.parse(readFileSync(journal, "utf8").trim().split("\n").at(-1));
    appendSignedEvent(journal, {
      schema_version: "1.0", type: "session.updated", timestamp: "2026-11-01T11:03:00.000Z", actor: "b", operation_id: "op-safety-test-1", session_id: sx,
      payload: {
        intent: "session report",
        result: { checkpoint_wait: true },
        record: { ...last.payload.record, state: "checkpoint_wait", waits: [{ reason: "safety", reference: "DEC-0001", started_at: "2026-11-01T11:03:00.000Z", ended_at: null }], recorded_at: "2026-11-01T11:03:00.000Z" },
      },
    });
    writeSnapshotFromLastEvent(r, sx);
  }, ["human_authorization_required", "session_history_forked"], "safety wait in tail");

  // Live/unowned open active_action -> session_busy; dead-owner open active_action -> human_authorization_required/session_history_forked.
  checkTailRefusal(({ r, gx, sx, journal }) => {
    const last = JSON.parse(readFileSync(journal, "utf8").trim().split("\n").at(-1));
    const liveAction = { id: "ACT-0001", goal_id: gx, command: "run", role: "coder", delegated: true, started_at: "2026-11-01T11:03:00.000Z" };
    appendSignedEvent(journal, {
      schema_version: "1.0", type: "session.updated", timestamp: "2026-11-01T11:03:00.000Z", actor: "b", operation_id: "op-live-act-1", session_id: sx,
      payload: {
        intent: "action admit",
        result: { active_action: liveAction },
        record: { ...last.payload.record, active_action: liveAction, recorded_at: "2026-11-01T11:03:00.000Z" },
      },
    });
    writeSnapshotFromLastEvent(r, sx);
  }, ["session_busy"], "live/unowned open active_action");

  checkTailRefusal(({ r, gx, sx, journal }) => {
    const last = JSON.parse(readFileSync(journal, "utf8").trim().split("\n").at(-1));
    const deadAction = { id: "ACT-0002", goal_id: gx, command: "run", role: "coder", delegated: true, started_at: "2026-11-01T11:03:00.000Z", owner_pid: 9999999 };
    appendSignedEvent(journal, {
      schema_version: "1.0", type: "session.updated", timestamp: "2026-11-01T11:03:00.000Z", actor: "b", operation_id: "op-dead-act-1", session_id: sx,
      payload: {
        intent: "action admit",
        result: { active_action: deadAction },
        record: { ...last.payload.record, active_action: deadAction, recorded_at: "2026-11-01T11:03:00.000Z" },
      },
    });
    writeSnapshotFromLastEvent(r, sx);
  }, ["human_authorization_required", "session_history_forked"], "dead-owner open active_action");

  // Backdated started_at < reportEvent.timestamp (Advisory F-0001).
  checkTailRefusal(({ r, sx, journal }) => {
    const rep = gdd(r, "session", "report", "--session", sx, "--now", "2026-11-01T11:05:00.000Z");
    assert.equal(rep.ok, true);
    const last = JSON.parse(readFileSync(journal, "utf8").trim().split("\n").at(-1));
    appendSignedEvent(journal, {
      schema_version: "1.0", type: "session.resumed", timestamp: "2026-11-01T11:06:00.000Z", actor: "b", operation_id: "op-backdate-1", session_id: sx,
      payload: {
        intent: "session continue",
        result: { continued: true },
        record: {
          ...last.payload.record, stretch: 2, approved_by: null, waits: [], state: "running",
          started_at: "2026-11-01T11:04:00.000Z", agreed_at: "2026-11-01T11:04:00.000Z", recorded_at: "2026-11-01T11:06:00.000Z",
          continuation: { actor: "b", report_event: last.id, report_reference: `${sx}:1` },
        },
      },
    });
    writeSnapshotFromLastEvent(r, sx);
  }, ["human_authorization_required", "session_history_forked"], "backdated started_at < reportEvent.timestamp");

  // Rule 17 invalid / unrecognized continuation shapes (wrong ref, extra property, non-plain).
  for (const [label, badContinuation] of [
    ["wrong report_reference", (repId, sx) => ({ actor: "b", report_event: repId, report_reference: `${sx}:99` })],
    ["missing report_event", (_repId, sx) => ({ actor: "b", report_event: "EVT-h0000000000000000", report_reference: `${sx}:1` })],
    ["extra property", (repId, sx) => ({ actor: "b", report_event: repId, report_reference: `${sx}:1`, extra: true })],
    ["array shape", () => ["bad"]],
    ["string shape", () => "bad"],
    ["null shape", () => null],
  ]) {
    checkTailRefusal(({ r, sx, journal }) => {
      const rep = gdd(r, "session", "report", "--session", sx, "--now", "2026-11-01T11:05:00.000Z");
      assert.equal(rep.ok, true);
      const last = JSON.parse(readFileSync(journal, "utf8").trim().split("\n").at(-1));
      const cont = badContinuation(last.id, sx);
      const rec = { ...last.payload.record, stretch: 2, approved_by: null, waits: [], state: "running", started_at: "2026-11-01T11:06:00.000Z", agreed_at: "2026-11-01T11:06:00.000Z", recorded_at: "2026-11-01T11:06:00.000Z" };
      if (cont !== undefined) rec.continuation = cont;
      // Write raw event when schema validation on malformed continuation is bypassed intentionally to test Rule 17 reader refusal.
      const existing = readFileSync(journal, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
      const ev = { schema_version: "1.0", type: "session.resumed", timestamp: "2026-11-01T11:06:00.000Z", actor: "b", operation_id: "op-rule17-1", session_id: sx, payload: { intent: "session continue", result: { continued: true }, record: rec } };
      ev.id = sessionEventId(ev, existing.map((item) => item.id));
      writeFileSync(journal, [...existing, ev].map((item) => JSON.stringify(item)).join("\n") + "\n");
      writeFileSync(join(r, ".gdd/sessions", sx, "session.json"), JSON.stringify(rec, null, 2) + "\n");
    }, ["human_authorization_required", "session_history_forked", "session_journal_malformed", "invalid_value"], `Rule 17 ${label}`);
  }

  // Non-autonomous prior session.reconciled in diverged tail: both --select-from (missing replayed_events) and human-approved same-session replay (populated replayed_events, discriminating recon.approved_by !== null).
  checkTailRefusal(({ r, sx }) => {
    git(r, "checkout", "--quiet", "-b", "b-sub");
    assert.equal(gdd(r, "session", "report", "--session", sx, "--now", "2026-11-01T11:02:00.000Z").ok, true);
    commitAll(r, "b-sub report");
    git(r, "checkout", "--quiet", "b");
    assert.equal(gdd(r, "session", "report", "--session", sx, "--now", "2026-11-01T11:03:00.000Z").ok, true);
    commitAll(r, "b report");
    git(r, "merge", "--no-commit", "b-sub");
    const hr = gdd(r, "session", "reconcile", "--select", sx, "--from", "HEAD", "--from", "MERGE_HEAD", "--select-from", "HEAD", "--approved-by", "Rodney", "--now", "2026-11-01T11:05:00.000Z");
    assert.equal(hr.ok, true, JSON.stringify(hr));
    commitAll(r, "b manual reconcile");
    assert.equal(gdd(r, "session", "continue", "--session", sx, "--actor", "b", "--now", "2026-11-01T11:06:00.000Z").ok, true);
  }, ["human_authorization_required", "session_history_forked"], "non-autonomous --select-from session.reconciled in tail");

  checkTailRefusal(({ r, sx }) => {
    git(r, "checkout", "--quiet", "-b", "b-sub");
    const subGoal = gdd(r, "goal", "start", "--title", "Branch Sub goal", "--outcome", "Sub works", "--success", "Sub passes", "--legacy-source", "sub", "--approved-by", "Rodney", "--now", "2026-11-01T10:15:00.000Z");
    assert.equal(subGoal.ok, true, JSON.stringify(subGoal));
    commitAll(r, "b-sub goal");
    git(r, "checkout", "--quiet", "b");
    const bGoal = gdd(r, "goal", "start", "--title", "Branch B sub goal", "--outcome", "B works", "--success", "B passes", "--legacy-source", "bsub", "--approved-by", "Rodney", "--now", "2026-11-01T10:20:00.000Z");
    assert.equal(bGoal.ok, true, JSON.stringify(bGoal));
    commitAll(r, "b goal");
    git(r, "merge", "--no-commit", "b-sub");
    const hr = gdd(r, "session", "reconcile", "--select", sx, "--from", "HEAD", "--from", "MERGE_HEAD", "--approved-by", "Rodney", "--now", "2026-11-01T10:30:00.000Z");
    assert.equal(hr.ok, true, JSON.stringify(hr));
    assert.equal(hr.reconciliation.approved_by, "Rodney");
    assert.ok(Array.isArray(hr.reconciliation.replayed_events) && hr.reconciliation.replayed_events.length > 0);
    assert.equal(hr.reconciliation.retired_sessions.length, 0);
    commitAll(r, "b human-approved replay reconcile");
    assert.equal(gdd(r, "session", "report", "--session", sx, "--now", "2026-11-01T11:05:00.000Z").ok, true);
    assert.equal(gdd(r, "session", "continue", "--session", sx, "--actor", "b", "--now", "2026-11-01T11:06:00.000Z").ok, true);
  }, ["human_authorization_required", "session_history_forked"], "human-approved replay session.reconciled with populated replayed_events in tail");

  // Autonomous continuation (approved_by: null) changing interval_ms or interval_source.
  for (const [label, patch] of [
    ["autonomous interval_ms change", { interval_ms: 1800000 }],
    ["autonomous interval_source change", { interval_source: "default" }],
  ]) {
    checkTailRefusal(({ r, sx, journal }) => {
      assert.equal(gdd(r, "session", "report", "--session", sx, "--now", "2026-11-01T11:05:00.000Z").ok, true);
      const last = JSON.parse(readFileSync(journal, "utf8").trim().split("\n").at(-1));
      appendSignedEvent(journal, {
        schema_version: "1.0", type: "session.resumed", timestamp: "2026-11-01T11:06:00.000Z", actor: "b", operation_id: `op-int-${label.replaceAll(/\W+/g, "-")}`, session_id: sx,
        payload: {
          intent: "session continue",
          result: { continued: true },
          record: {
            ...last.payload.record, stretch: 2, approved_by: null, waits: [], state: "running",
            started_at: "2026-11-01T11:06:00.000Z", agreed_at: "2026-11-01T11:06:00.000Z", recorded_at: "2026-11-01T11:06:00.000Z",
            continuation: { actor: "b", report_event: last.id, report_reference: `${sx}:1` },
            ...patch,
          },
        },
      });
      writeSnapshotFromLastEvent(r, sx);
    }, ["human_authorization_required", "session_history_forked"], label);
  }

  // Common-prefix open active_action (active !== null at common anchor) must refuse even when both branches finish it and continue autonomously.
  {
    const ro = fixtureDir("session-common-open-act-");
    git(ro, "init", "--quiet", "--initial-branch=main");
    assert.equal(gdd(ro, "init").ok, true);
    installMergeBoundary(ro);
    const gx = gdd(ro, "goal", "start", "--title", "Base", "--outcome", "It works", "--success", "It works", "--legacy-source", "open-act", "--approved-by", "Rodney").goal_id;
    const sx = gdd(ro, "session", "start", "--goal", gx, "--interval-seconds", "3600", "--approved-by", "Rodney", "--now", "2026-11-01T10:00:00.000Z").event.session_id;
    const jPath = join(ro, JOURNAL);
    const sLast = JSON.parse(readFileSync(jPath, "utf8").trim().split("\n").at(-1));
    const openAct = { id: "ACT-COMMON", goal_id: gx, command: "run", role: "coder", delegated: true, started_at: "2026-11-01T10:30:00.000Z" };
    appendSignedEvent(jPath, {
      schema_version: "1.0", type: "session.updated", timestamp: "2026-11-01T10:30:00.000Z", actor: "common", operation_id: "op-common-open", session_id: sx,
      payload: { intent: "action admit", result: { active_action: openAct }, record: { ...sLast.payload.record, active_action: openAct, recorded_at: "2026-11-01T10:30:00.000Z" } },
    });
    writeSnapshotFromLastEvent(ro, sx);
    commitAll(ro, "common prefix with open action");

    for (const [br, finTs, repTs, contTs] of [
      ["a", "2026-11-01T10:40:00.000Z", "2026-11-01T11:01:00.000Z", "2026-11-01T11:02:00.000Z"],
      ["b", "2026-11-01T10:45:00.000Z", "2026-11-01T11:03:00.000Z", "2026-11-01T11:04:00.000Z"],
    ]) {
      git(ro, "checkout", "--quiet", "main");
      git(ro, "checkout", "--quiet", "-b", br);
      const last = JSON.parse(readFileSync(jPath, "utf8").trim().split("\n").at(-1));
      appendSignedEvent(jPath, {
        schema_version: "1.0", type: "session.updated", timestamp: finTs, actor: br, operation_id: `op-fin-${br}`, session_id: sx,
        payload: { intent: "action finish", result: { finished_action: openAct }, record: { ...last.payload.record, active_action: null, recorded_at: finTs } },
      });
      writeSnapshotFromLastEvent(ro, sx);
      assert.equal(gdd(ro, "session", "report", "--session", sx, "--now", repTs).ok, true);
      assert.equal(gdd(ro, "session", "continue", "--session", sx, "--actor", br, "--now", contTs).ok, true);
      commitAll(ro, `${br} finished and continued`);
    }

    git(ro, "checkout", "--quiet", "a");
    git(ro, "merge", "--no-commit", "b");
    const jBefore = readFileSync(jPath, "utf8");
    const err = gdd(ro, "session", "reconcile", "--select", sx, "--from", "HEAD", "--from", "MERGE_HEAD", "--now", "2026-11-01T11:30:00.000Z");
    assert.equal(err.ok, false, JSON.stringify(err));
    assert.ok(["human_authorization_required", "session_history_forked"].includes(err.code), `got ${err.code}`);
    assert.equal(readFileSync(jPath, "utf8"), jBefore);
  }
});

// verifies: B-700d3fde, B-da39e2e2, B-fc03ce58
test("re-merging a previously reconciled losing branch (Variants A/B/C) resolves sibling anchors/reports cleanly and refuses corrupted deltas before disk writes", () => {
  // Base setup for Variants A & B: common 10:00Z, branch-a 11:02Z, branch-b 11:06Z, branch-ab reconciles branch-b at 11:10Z.
  const baseRepo = fixtureDir("session-remerge-ab-");
  git(baseRepo, "init", "--quiet", "--initial-branch=main");
  assert.equal(gdd(baseRepo, "init").ok, true);
  installMergeBoundary(baseRepo);
  const g0 = gdd(baseRepo, "goal", "start", "--title", "Base", "--outcome", "It works", "--success", "It passes", "--legacy-source", "remerge", "--approved-by", "Rodney", "--now", "2026-11-01T10:00:00.000Z").goal_id;
  const s = gdd(baseRepo, "session", "start", "--goal", g0, "--interval-seconds", "3600", "--approved-by", "Rodney", "--now", "2026-11-01T10:00:00.000Z").event.session_id;
  commitAll(baseRepo, "common");

  git(baseRepo, "checkout", "--quiet", "-b", "branch-a");
  assert.equal(gdd(baseRepo, "session", "report", "--session", s, "--now", "2026-11-01T11:01:00.000Z").ok, true);
  assert.equal(gdd(baseRepo, "session", "continue", "--session", s, "--actor", "a", "--now", "2026-11-01T11:02:00.000Z").ok, true);
  commitAll(baseRepo, "branch-a stretch 2");

  git(baseRepo, "checkout", "--quiet", "main");
  git(baseRepo, "checkout", "--quiet", "-b", "branch-b");
  assert.equal(gdd(baseRepo, "session", "report", "--session", s, "--now", "2026-11-01T11:05:00.000Z").ok, true);
  assert.equal(gdd(baseRepo, "session", "continue", "--session", s, "--actor", "b", "--now", "2026-11-01T11:06:00.000Z").ok, true);
  commitAll(baseRepo, "branch-b stretch 2");

  git(baseRepo, "checkout", "--quiet", "branch-a");
  git(baseRepo, "checkout", "--quiet", "-b", "branch-ab");
  git(baseRepo, "merge", "--no-commit", "branch-b");
  const rab = gdd(baseRepo, "session", "reconcile", "--select", s, "--from", "HEAD", "--from", "MERGE_HEAD", "--now", "2026-11-01T11:10:00.000Z");
  assert.equal(rab.ok, true, JSON.stringify(rab));
  assert.equal(rab.reconciliation.approved_by, null);
  commitAll(baseRepo, "branch-ab reconciled");

  // Variant A: branch-b enrolls a new goal and re-merges into branch-ab.
  const copyA = fixtureDir("session-remerge-varA-");
  cpSync(baseRepo, copyA, { recursive: true });
  try {
    git(copyA, "checkout", "--quiet", "branch-b");
    assert.equal(gdd(copyA, "goal", "start", "--title", "B2 goal", "--outcome", "B2 works", "--success", "B2 passes", "--legacy-source", "b2", "--approved-by", "Rodney", "--now", "2026-11-01T11:12:00.000Z").ok, true);
    commitAll(copyA, "branch-b goal B2");
    git(copyA, "checkout", "--quiet", "branch-ab");
    git(copyA, "merge", "--no-commit", "branch-b");
    const r2a = gdd(copyA, "session", "reconcile", "--select", s, "--from", "HEAD", "--from", "MERGE_HEAD", "--now", "2026-11-01T12:15:00.000Z");
    assert.equal(r2a.ok, true, JSON.stringify(r2a));
    assert.equal(r2a.reconciliation.approved_by, null);
    assert.equal(r2a.session.started_at, "2026-11-01T11:02:00.000Z");
    const stA = gdd(copyA, "session", "status", "--session", s, "--now", "2026-11-01T12:16:00.000Z");
    assert.equal(stA.timing, "known", JSON.stringify(stA));
    assert.equal(stA.started_at, "2026-11-01T11:02:00.000Z");
    assert.deepEqual(validateSessions(PROCESS_ROOT, copyA), []);
  } finally {
    rmSync(copyA, { recursive: true, force: true });
  }

  // Variant B + Pre-write atomicity: branch-b runs stretch-2 session report and re-merges via reconcile --all; then forged running-after-checkpoint_wait delta refuses before mutating disk.
  const copyB = fixtureDir("session-remerge-varB-");
  cpSync(baseRepo, copyB, { recursive: true });
  try {
    git(copyB, "checkout", "--quiet", "branch-b");
    assert.equal(gdd(copyB, "session", "report", "--session", s, "--now", "2026-11-01T12:07:00.000Z").ok, true);
    commitAll(copyB, "branch-b stretch 2 report");
    git(copyB, "checkout", "--quiet", "branch-ab");
    git(copyB, "merge", "--no-commit", "branch-b");
    const allB = gdd(copyB, "reconcile", "--all", "--now", "2026-11-01T12:15:00.000Z");
    assert.equal(allB.ok, true, JSON.stringify(allB));
    assert.equal(allB.applied, true);
    const stB = gdd(copyB, "session", "status", "--session", s, "--now", "2026-11-01T12:16:00.000Z");
    assert.equal(stB.timing, "known", JSON.stringify(stB));
    assert.equal(stB.state, "running");
    assert.equal(stB.started_at, "2026-11-01T11:02:00.000Z");
    assert.deepEqual(validateSessions(PROCESS_ROOT, copyB), []);
    commitAll(copyB, "branch-ab re-merged branch-b report");

    // Pre-write check: a third merge trying to replay a forged running event on branch-b's stretch 2 after checkpoint_wait must refuse without touching events.jsonl or session.json.
    git(copyB, "checkout", "--quiet", "branch-b");
    const jB = join(copyB, JOURNAL);
    const lastB = JSON.parse(readFileSync(jB, "utf8").trim().split("\n").at(-1));
    appendSignedEvent(jB, {
      schema_version: "1.0", type: "session.updated", timestamp: "2026-11-01T12:08:00.000Z", actor: "b", operation_id: "op-run-after-cw-b", session_id: s,
      payload: { intent: "goal enroll", result: { goal_id: g0 }, record: { ...lastB.payload.record, state: "running", waits: [], recorded_at: "2026-11-01T12:08:00.000Z" } },
    });
    writeSnapshotFromLastEvent(copyB, s);
    commitAll(copyB, "branch-b forged running after checkpoint_wait");
    git(copyB, "checkout", "--quiet", "branch-ab");
    git(copyB, "merge", "--no-commit", "branch-b");
    const jBefore = readFileSync(join(copyB, JOURNAL), "utf8");
    const snapBefore = readFileSync(join(copyB, ".gdd/sessions", s, "session.json"), "utf8");
    const errAtomic = gdd(copyB, "session", "reconcile", "--select", s, "--from", "HEAD", "--from", "MERGE_HEAD", "--now", "2026-11-01T12:20:00.000Z");
    assert.equal(errAtomic.ok, false, JSON.stringify(errAtomic));
    assert.equal(readFileSync(join(copyB, JOURNAL), "utf8"), jBefore);
    assert.equal(readFileSync(join(copyB, ".gdd/sessions", s, "session.json"), "utf8"), snapBefore);
  } finally {
    rmSync(copyB, { recursive: true, force: true });
  }

  // Variant C + prefixReplay exercise: branch-b already had report_b2 replayed in recon_ab, then continues to stretch 3 and re-merges into branch-ab (which already continued to stretch 3).
  const copyC = fixtureDir("session-remerge-varC-");
  git(copyC, "init", "--quiet", "--initial-branch=main");
  assert.equal(gdd(copyC, "init").ok, true);
  installMergeBoundary(copyC);
  try {
    const gc = gdd(copyC, "goal", "start", "--title", "Base", "--outcome", "It works", "--success", "It passes", "--legacy-source", "varc", "--approved-by", "Rodney", "--now", "2026-11-01T10:00:00.000Z").goal_id;
    const sc = gdd(copyC, "session", "start", "--goal", gc, "--interval-seconds", "3600", "--approved-by", "Rodney", "--now", "2026-11-01T10:00:00.000Z").event.session_id;
    commitAll(copyC, "common");

    git(copyC, "checkout", "--quiet", "-b", "branch-a");
    assert.equal(gdd(copyC, "session", "report", "--session", sc, "--now", "2026-11-01T11:01:00.000Z").ok, true);
    assert.equal(gdd(copyC, "session", "continue", "--session", sc, "--actor", "a", "--now", "2026-11-01T11:02:00.000Z").ok, true);
    assert.equal(gdd(copyC, "session", "report", "--session", sc, "--now", "2026-11-01T12:02:00.000Z").ok, true);
    assert.equal(gdd(copyC, "session", "continue", "--session", sc, "--actor", "a", "--now", "2026-11-01T12:03:00.000Z").ok, true);
    commitAll(copyC, "branch-a stretch 3");

    git(copyC, "checkout", "--quiet", "main");
    git(copyC, "checkout", "--quiet", "-b", "branch-b");
    assert.equal(gdd(copyC, "session", "report", "--session", sc, "--now", "2026-11-01T11:05:00.000Z").ok, true);
    assert.equal(gdd(copyC, "session", "continue", "--session", sc, "--actor", "b", "--now", "2026-11-01T11:06:00.000Z").ok, true);
    assert.equal(gdd(copyC, "session", "report", "--session", sc, "--now", "2026-11-01T12:07:00.000Z").ok, true);
    commitAll(copyC, "branch-b stretch 2 + report_b2");

    git(copyC, "checkout", "--quiet", "branch-a");
    git(copyC, "checkout", "--quiet", "-b", "branch-ab");
    git(copyC, "merge", "--no-commit", "branch-b");
    const r1c = gdd(copyC, "session", "reconcile", "--select", sc, "--from", "HEAD", "--from", "MERGE_HEAD", "--now", "2026-11-01T12:10:00.000Z");
    assert.equal(r1c.ok, true, JSON.stringify(r1c));
    commitAll(copyC, "branch-ab reconciled report_b2 into stretch 3");

    // Advance branch-b to stretch 3 referencing report_b2 and re-merge into branch-ab.
    git(copyC, "checkout", "--quiet", "branch-b");
    assert.equal(gdd(copyC, "session", "continue", "--session", sc, "--actor", "b", "--now", "2026-11-01T12:12:00.000Z").ok, true);
    commitAll(copyC, "branch-b stretch 3");

    git(copyC, "checkout", "--quiet", "branch-ab");
    git(copyC, "merge", "--no-commit", "branch-b");
    const r2c = gdd(copyC, "session", "reconcile", "--select", sc, "--from", "HEAD", "--from", "MERGE_HEAD", "--now", "2026-11-01T12:20:00.000Z");
    assert.equal(r2c.ok, true, JSON.stringify(r2c));
    assert.equal(r2c.reconciliation.approved_by, null);
    assert.equal(r2c.session.stretch, 3);
    assert.equal(r2c.session.started_at, "2026-11-01T12:03:00.000Z");
    const stC = gdd(copyC, "session", "status", "--session", sc, "--now", "2026-11-01T12:21:00.000Z");
    assert.equal(stC.timing, "known", JSON.stringify(stC));
    assert.equal(stC.started_at, "2026-11-01T12:03:00.000Z");
    assert.deepEqual(validateSessions(PROCESS_ROOT, copyC), []);
  } finally {
    rmSync(copyC, { recursive: true, force: true });
  }
});

// verifies: B-c058c646, B-700d3fde, B-fc03ce58
test("continueSession after reconciling equal-stretch checkpoint_wait branches selects winning report and preserves third-branch auto-reconciliation", () => {
  const root = fixtureDir("session-continue-cw-");
  git(root, "init", "--quiet", "--initial-branch=main");
  assert.equal(gdd(root, "init").ok, true);
  installMergeBoundary(root);
  const g0 = gdd(root, "goal", "start", "--title", "Base", "--outcome", "It works", "--success", "It passes", "--legacy-source", "cw", "--approved-by", "Rodney", "--now", "2026-11-01T10:00:00.000Z").goal_id;
  const s = gdd(root, "session", "start", "--goal", g0, "--interval-seconds", "3600", "--approved-by", "Rodney", "--now", "2026-11-01T10:00:00.000Z").event.session_id;
  commitAll(root, "common");

  git(root, "checkout", "--quiet", "-b", "branch-a");
  assert.equal(gdd(root, "session", "report", "--session", s, "--now", "2026-11-01T11:01:00.000Z").ok, true);
  assert.equal(gdd(root, "session", "continue", "--session", s, "--actor", "a", "--now", "2026-11-01T11:02:00.000Z").ok, true);
  const repA2 = gdd(root, "session", "report", "--session", s, "--now", "2026-11-01T12:03:00.000Z").event.id;
  commitAll(root, "branch-a checkpoint_wait");

  git(root, "checkout", "--quiet", "main");
  git(root, "checkout", "--quiet", "-b", "branch-b");
  assert.equal(gdd(root, "session", "report", "--session", s, "--now", "2026-11-01T11:05:00.000Z").ok, true);
  assert.equal(gdd(root, "session", "continue", "--session", s, "--actor", "b", "--now", "2026-11-01T11:06:00.000Z").ok, true);
  const repB2 = gdd(root, "session", "report", "--session", s, "--now", "2026-11-01T12:07:00.000Z").event.id;
  assert.notEqual(repA2, repB2);
  commitAll(root, "branch-b checkpoint_wait");

  git(root, "checkout", "--quiet", "main");
  git(root, "checkout", "--quiet", "-b", "branch-c");
  assert.equal(gdd(root, "session", "report", "--session", s, "--now", "2026-11-01T11:08:00.000Z").ok, true);
  assert.equal(gdd(root, "session", "continue", "--session", s, "--actor", "c", "--now", "2026-11-01T11:09:00.000Z").ok, true);
  commitAll(root, "branch-c stretch 2");

  git(root, "checkout", "--quiet", "branch-a");
  git(root, "merge", "--no-commit", "branch-b");
  const rab = gdd(root, "session", "reconcile", "--select", s, "--from", "HEAD", "--from", "MERGE_HEAD", "--now", "2026-11-01T12:10:00.000Z");
  assert.equal(rab.ok, true, JSON.stringify(rab));
  assert.equal(rab.session.state, "checkpoint_wait");
  commitAll(root, "reconciled ab checkpoint_wait");

  const contA3 = gdd(root, "session", "continue", "--session", s, "--actor", "a", "--now", "2026-11-01T12:11:00.000Z");
  assert.equal(contA3.ok, true, JSON.stringify(contA3));
  assert.equal(contA3.continuation.report_event, repA2, "must bind to winning stretch report, never losing replayed report");
  commitAll(root, "branch-a stretch 3");

  git(root, "merge", "--no-commit", "branch-c");
  const rac = gdd(root, "session", "reconcile", "--select", s, "--from", "HEAD", "--from", "MERGE_HEAD", "--now", "2026-11-01T12:20:00.000Z");
  assert.equal(rac.ok, true, JSON.stringify(rac));
  assert.equal(rac.reconciliation.approved_by, null);
  assert.equal(rac.session.stretch, 3);
  assert.equal(rac.session.started_at, "2026-11-01T12:11:00.000Z");
  assert.deepEqual(validateSessions(PROCESS_ROOT, root), []);
});

// verifies: B-700d3fde, B-fc03ce58
test("historical replayed autonomous continuations cannot authorize same-stretch wait-only or running-vs-checkpoint_wait merges", () => {
  const setupRepo = () => {
    const r = fixtureDir("session-hist-replay-fail-");
    git(r, "init", "--quiet", "--initial-branch=main");
    assert.equal(gdd(r, "init").ok, true);
    installMergeBoundary(r);
    const g0 = gdd(r, "goal", "start", "--title", "Base", "--outcome", "It works", "--success", "It passes", "--legacy-source", "hist", "--approved-by", "Rodney", "--now", "2026-11-01T10:00:00.000Z").goal_id;
    const s = gdd(r, "session", "start", "--goal", g0, "--interval-seconds", "3600", "--approved-by", "Rodney", "--now", "2026-11-01T10:00:00.000Z").event.session_id;
    commitAll(r, "common");

    git(r, "checkout", "--quiet", "-b", "branch-a");
    assert.equal(gdd(r, "session", "report", "--session", s, "--now", "2026-11-01T11:01:00.000Z").ok, true);
    assert.equal(gdd(r, "session", "continue", "--session", s, "--actor", "a", "--now", "2026-11-01T11:02:00.000Z").ok, true);
    commitAll(r, "branch-a stretch 2");

    git(r, "checkout", "--quiet", "branch-a");
    git(r, "checkout", "--quiet", "-b", "branch-a2");
    assert.equal(gdd(r, "session", "report", "--session", s, "--now", "2026-11-01T12:03:00.000Z").ok, true);
    commitAll(r, "branch-a2 wait");

    git(r, "checkout", "--quiet", "main");
    git(r, "checkout", "--quiet", "-b", "branch-b");
    assert.equal(gdd(r, "session", "report", "--session", s, "--now", "2026-11-01T11:05:00.000Z").ok, true);
    assert.equal(gdd(r, "session", "continue", "--session", s, "--actor", "b", "--now", "2026-11-01T11:06:00.000Z").ok, true);
    commitAll(r, "branch-b stretch 2");

    git(r, "checkout", "--quiet", "branch-a");
    git(r, "checkout", "--quiet", "-b", "branch-ab");
    git(r, "merge", "--no-commit", "branch-b");
    assert.equal(gdd(r, "session", "reconcile", "--select", s, "--from", "HEAD", "--from", "MERGE_HEAD", "--now", "2026-11-01T11:10:00.000Z").ok, true);
    commitAll(r, "branch-ab reconciled");
    return { r, s };
  };

  // Subcase A: wait-only divergence on stretch 2 with historical replayed continue_b2 in branch-ab.
  const subA = setupRepo();
  assert.equal(gdd(subA.r, "session", "report", "--session", subA.s, "--now", "2026-11-01T12:04:00.000Z").ok, true);
  commitAll(subA.r, "branch-ab wait");
  git(subA.r, "merge", "--no-commit", "branch-a2");
  const jA = readFileSync(join(subA.r, JOURNAL), "utf8");
  const errA = gdd(subA.r, "session", "reconcile", "--select", subA.s, "--from", "HEAD", "--from", "MERGE_HEAD", "--now", "2026-11-01T12:10:00.000Z");
  assert.equal(errA.ok, false, JSON.stringify(errA));
  assert.ok(["human_authorization_required", "session_history_forked"].includes(errA.code), `got ${errA.code}`);
  assert.equal(readFileSync(join(subA.r, JOURNAL), "utf8"), jA);

  // Subcase B: running vs checkpoint_wait divergence on stretch 2 with historical replayed continue_b2 in branch-ab.
  const subB = setupRepo();
  assert.equal(gdd(subB.r, "goal", "start", "--title", "AB goal", "--outcome", "AB works", "--success", "AB passes", "--legacy-source", "ab", "--approved-by", "Rodney", "--now", "2026-11-01T11:15:00.000Z").ok, true);
  commitAll(subB.r, "branch-ab running goal");
  git(subB.r, "merge", "--no-commit", "branch-a2");
  const jB = readFileSync(join(subB.r, JOURNAL), "utf8");
  const errB = gdd(subB.r, "session", "reconcile", "--select", subB.s, "--from", "HEAD", "--from", "MERGE_HEAD", "--now", "2026-11-01T12:10:00.000Z");
  assert.equal(errB.ok, false, JSON.stringify(errB));
  assert.ok(["human_authorization_required", "session_history_forked"].includes(errB.code), `got ${errB.code}`);
  assert.equal(readFileSync(join(subB.r, JOURNAL), "utf8"), jB);
});
