// Process designer: Rodney Willis
// gdd usage record and gdd prices: the usage ledger's content-addressed
// records, the closed sets they refuse outside of, the price table a person
// appends to, and the cost sheet that prices the counts at report time.

import { fixtureDir } from "./fixture-temp.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { validate } from "../lib/schema.mjs";
import { currentRecords, priceInForce, readUsageRecords, replaceWorkerReads, usageRecordPath, writeUsageRecord } from "../lib/usage.mjs";

// verifies: B-0b44d963
test("merged reads with the same recording instant select the latest session end", () => {
  const read = (hash, ended, input, recorded = "2026-10-04T10:00:00Z") => ({ source: "read", provider: "claude",
    worker: { session_id: "same-worker" }, transcript_sha256: hash, recorded_at: recorded,
    ended_at: ended, tokens: { input } });
  const earlier = read("a", "2026-10-04T09:00:00Z", 10);
  const later = read("b", "2026-10-04T09:05:00Z", 20);
  assert.deepEqual(currentRecords([earlier, later]).records, [later]);
  assert.deepEqual(currentRecords([later, earlier]).records, [later]);
  assert.deepEqual(currentRecords([earlier, { ...later, recorded_at: "2026-10-04T10:01:00Z" }]).records[0].tokens, { input: 20 });
});


// verifies: B-0b44d963, B-1567e544
test("merged reads rank recording instants chronologically across whole, scoped and empty repairs", () => {
  const read = (recorded, input, extra = {}) => ({ source: "read", provider: "claude",
    subject: { kind: "goal", id: "A" }, worker: { session_id: "worker" },
    transcript_sha256: String(input), recorded_at: recorded,
    ended_at: "2026-10-04T09:00:00Z", tokens: { input }, ...extra });
  for (const [earlier, later] of [
    ["2026-10-04T10:00:00Z", "2026-10-04T10:00:00.001Z"],
    ["2026-10-04T10:00:00.0001Z", "2026-10-04T10:00:00.0009Z"],
    ["2026-10-04T11:00:00.00010+01:00", "2026-10-04T10:00:00.0001001Z"],
    ["2026-10-04T11:00:00+01:00", "2026-10-04T10:00:00.001Z"],
  ]) {
    for (const oldScope of [{}, { read_scope: "subject" }, { read_scope: "subject", read_empty: true, tokens: {} }]) {
      const old = read(earlier, 10, oldScope);
      for (const newScope of [{}, { read_scope: "subject" }, { read_scope: "subject", read_empty: true, tokens: {} }]) {
        const repair = read(later, 20, newScope);
        for (const order of [[old, repair], [repair, old]]) {
          assert.deepEqual(currentRecords(order).records, repair.read_empty ? [] : [repair]);
        }
      }
    }
  }
  const whole = read("2026-10-04T10:00:00Z", 10);
  for (const recorded of ["2026-10-04T10:00:00.000Z", "2026-10-04T11:00:00+01:00"]) {
    const scoped = read(recorded, 20, { read_scope: "subject" });
    for (const order of [[whole, scoped], [scoped, whole]]) {
      assert.deepEqual(currentRecords(order).records, [scoped], "equal instants retain explicit scope priority");
    }
    const tied = read(recorded, 20);
    const sameForm = { ...tied, recorded_at: whole.recorded_at };
    const expected = currentRecords([whole, sameForm]).records[0].tokens;
    for (const order of [[whole, tied], [tied, whole]]) {
      assert.deepEqual(currentRecords(order).records[0].tokens, expected, "equal instants retain the same-scope fingerprint tie-break");
    }
  }
});

// verifies: B-0b44d963, B-1567e544
test("merged whole-worker reads replace removed subjects while scoped reads preserve neighbors", () => {
  const read = (id, input, recorded, extra = {}) => ({ source: "read", provider: "claude",
    subject: { kind: id === "overhead" ? "overhead" : "goal", id }, worker: { session_id: "worker" },
    transcript_sha256: recorded, recorded_at: recorded, ended_at: "2026-10-04T09:00:00Z", tokens: { input }, ...extra });
  const old = read("A", 10, "2026-10-04T10:00:00Z");
  const newer = read("B", 10, "2026-10-04T10:01:00Z");
  for (const first of [old, { ...old, subject: { kind: "overhead", id: "overhead" } }]) {
    assert.deepEqual(currentRecords([first, newer]).records, [newer]);
    assert.deepEqual(currentRecords([newer, first]).records, [newer]);
  }
  const repair = read("A", 15, "2026-10-04T10:02:00Z", { read_scope: "subject" });
  assert.deepEqual(new Set(currentRecords([old, newer, repair]).records), new Set([newer, repair]));
  const shorter = { ...repair, ended_at: "2026-10-04T08:00:00Z", read_ended_at: newer.ended_at };
  assert.deepEqual(new Set(currentRecords([old, newer, shorter]).records), new Set([newer, shorter]));
  const empty = { ...repair, read_empty: true, tokens: {} };
  assert.deepEqual(currentRecords([old, newer, empty]).records, [newer]);
  const whole = read("C", 25, "2026-10-04T10:03:00Z");
  assert.deepEqual(currentRecords([old, newer, repair, whole]).records, [whole]);
  const subjectEarly = { ...newer, ended_at: "2026-10-04T08:00:00Z" };
  assert.deepEqual(currentRecords([old, subjectEarly]).records, [old], "legacy reads rank by whole-worker end");
  for (let index = 0; index < 16; index++) {
    const tied = { ...old, read_scope: "subject", tokens: { input: 15 }, transcript_sha256: String(index) };
    for (const order of [[old, tied], [tied, old]]) {
      assert.deepEqual(currentRecords(order).records, [tied], "an explicit subject repair wins an equal baseline end and recording time");
    }
  }
});

// verifies: B-0b44d963, B-1567e544
test("scoped deletion preserves unrelated whole-read ranking after stale merges and repeated repairs", () => {
  const processRoot = fileURLToPath(new URL("..", import.meta.url));
  const at = (hour) => `2026-10-04T${String(hour).padStart(2, "0")}:00:00Z`;
  for (const [empty, fractional] of [[false, false], [true, false], [false, true], [true, true]]) {
    const recorded = fractional
      ? { a: at(11), b: "2026-10-04T11:00:00.0001Z", c: "2026-10-04T11:00:00.0002Z" }
      : { a: at(11), b: at(12), c: at(13) };
    const read = (id, input, end, batch) => ({ schema_version: "1.0", subject: { kind: "goal", id },
      node_id: null, round: null, role: null, provider: "claude", model: "test", reasoning: null,
      source: "read", backfilled: false, started_at: at(1), ended_at: at(end), tokens: { input },
      as_reported: {}, time_ms: {}, worker: { session_id: "shared" }, transcript_sha256: batch.repeat(64),
      recorded_by: "test", recorded_at: recorded[batch] ?? recorded.c });
    const root = fixtureDir("gdd-usage-batch-rank-");
    const old = [read("A", 10, fractional ? 10 : 9, "a"), read("B", 20, fractional ? 8 : 7, "a")];
    const newer = [read("A", 30, 10, "b"), read("B", 40, 8, "b")];
    for (const record of newer) writeUsageRecord(processRoot, root, record);
    const neighborPath = usageRecordPath(root, newer[1]);
    const neighborBytes = readFileSync(neighborPath);
    const repair = [read("A", 35, 10, "c"), read("B", 40, 8, "c")].filter((r) => !empty || r.subject.id === "B");
    const options = { subject: { kind: "goal", id: "A" } };
    const preview = { records: newer };
    const dry = replaceWorkerReads(processRoot, root, repair, { ...options, dryRun: true, preview });
    const actual = replaceWorkerReads(processRoot, root, repair, options);
    assert.deepEqual(actual, dry, "dry-run mutations match real writes");
    assert.deepEqual(readFileSync(neighborPath), neighborBytes);
    assert.equal(existsSync(usageRecordPath(root, newer[0])), false, "selected whole-read member is removed");
    for (let round = 0; round < 2; round++) {
      for (const merged of [[...old, ...preview.records], [...preview.records, ...old]]) {
        const selected = currentRecords(merged).records;
        assert.equal(selected.find((r) => r.subject.id === "B").tokens.input, 40);
        assert.equal(selected.filter((r) => r.subject.id === "A").length, empty ? 0 : 1);
        if (!empty) assert.equal(selected.find((r) => r.subject.id === "A").tokens.input, 35);
      }
      assert.deepEqual(new Set(readUsageRecords(processRoot, root).records), new Set(currentRecords(preview.records).records));
      const again = replaceWorkerReads(processRoot, root, repair, { ...options, dryRun: true, preview });
      assert.equal(again.written.length, 0, "repeated repair preserves batch witnesses and is a no-op");
      assert.equal(replaceWorkerReads(processRoot, root, repair, options).written.length, 0);
    }
    for (const record of old) writeUsageRecord(processRoot, root, record);
    assert.equal(readUsageRecords(processRoot, root).records.find((r) => r.subject.id === "B").tokens.input, 40);
    const revised = repair.map((r) => ({ ...r, transcript_sha256: "d".repeat(64), tokens: { input: 36 } }));
    replaceWorkerReads(processRoot, root, revised, { ...options, dryRun: true, preview });
    replaceWorkerReads(processRoot, root, revised, options);
    assert.equal(currentRecords([...old, ...preview.records]).records.find((r) => r.subject.id === "B").tokens.input, 40,
      "a changed repair inherits earlier deletion witnesses");
    assert.deepEqual(readFileSync(neighborPath), neighborBytes);
    const removedNeighbor = replaceWorkerReads(processRoot, root, [read("A", 36, 11, "e")],
      { subject: { kind: "goal", id: "B" } });
    const absent = read("C", 99, 9, "a");
    assert.equal(currentRecords([...old, absent, ...preview.records.filter((r) => r.subject.id !== "B"), ...removedNeighbor.written])
      .records.some((r) => r.subject.id === "C"), false, "an entirely removed baseline still suppresses older removed attribution");
    const whole = [read("C", 50, 14, "d")];
    replaceWorkerReads(processRoot, root, whole);
    assert.deepEqual(readUsageRecords(processRoot, root).records, whole, "whole-worker replacement clears repair metadata");
  }
});

// verifies: B-0b44d963, B-1567e544
test("scoped deletion preserves whole-batch fingerprint ties and refuses malformed ranking witnesses", () => {
  const processRoot = fileURLToPath(new URL("..", import.meta.url));
  const schema = JSON.parse(readFileSync(new URL("../schemas/usage.schema.json", import.meta.url), "utf8"));
  const base = { schema_version: "1.0", node_id: null, round: null, role: null, provider: "claude", model: "test",
    reasoning: null, source: "read", backfilled: false, started_at: "2026-10-04T01:00:00Z",
    ended_at: "2026-10-04T10:00:00Z", as_reported: {}, time_ms: {}, worker: { session_id: "tied" },
    recorded_by: "test", recorded_at: "2026-10-04T11:00:00Z" };
  const batches = ["a", "b"].map((hash, index) => ["A", "B"].map((id) => ({ ...base,
    subject: { kind: "goal", id }, transcript_sha256: hash.repeat(64), tokens: { input: index + 1 } })));
  const all = batches.flat();
  const winner = currentRecords(all).records;
  const loser = all.filter((r) => !winner.includes(r));
  const preview = { records: winner };
  const repair = winner.map((r) => ({ ...r, transcript_sha256: "c".repeat(64), recorded_at: "2026-10-04T12:00:00Z" }));
  replaceWorkerReads(processRoot, fixtureDir("gdd-usage-tie-"), repair,
    { subject: { kind: "goal", id: "A" }, dryRun: true, preview });
  const scoped = preview.records.find((r) => r.read_scope === "subject");
  for (const merged of [[...loser, ...preview.records], [...preview.records, ...loser], [...all, ...preview.records]]) {
    assert.deepEqual(currentRecords(merged).records.find((r) => r.subject.id === "B"), winner.find((r) => r.subject.id === "B"));
  }
  assert.deepEqual(validate(scoped, schema), []);
  for (const invalid of [[], [{ unknown: true }], [{ ...scoped.read_removed[0], record_sha256: "wrong" }],
    [{ ...scoped.read_removed[0], transcript_sha256: "unknown" }]]) {
    assert.ok(validate({ ...scoped, read_removed: invalid }, schema).length > 0, "unknown witness forms refuse");
  }
  assert.ok(validate({ ...scoped, source: "reported" }, schema).length > 0);
  const { read_scope, ...unscoped } = scoped;
  assert.ok(validate(unscoped, schema).length > 0);
  const root = fixtureDir("gdd-usage-invalid-rank-");
  const invalidDate = { ...scoped, read_removed: [{ ...scoped.read_removed[0], ended_at: "2026-02-30T00:00:00Z" }] };
  assert.throws(() => writeUsageRecord(processRoot, root, invalidDate), { code: "schema_violation" });
  const stored = writeUsageRecord(processRoot, root, scoped);
  writeFileSync(stored.path, JSON.stringify(invalidDate));
  assert.equal(readUsageRecords(processRoot, root).unreadable.length, 1, "impossible calendar times contribute nothing");
  assert.deepEqual(readUsageRecords(processRoot, root).records, []);
});

// verifies: B-0b44d963, B-1567e544, B-42d061a7
test("identityless scoped witnesses stay independent without changing identified worker selection or ledger bytes", () => {
  const processRoot = fileURLToPath(new URL("..", import.meta.url));
  const schema = JSON.parse(readFileSync(new URL("../schemas/usage.schema.json", import.meta.url), "utf8"));
  const base = { schema_version: "1.0", subject: { kind: "goal", id: "G" }, node_id: null, round: null,
    role: null, provider: "claude", model: "test", reasoning: null, source: "read", backfilled: false,
    started_at: "2026-10-04T01:00:00Z", ended_at: "2026-10-04T10:00:00Z", tokens: { input: 1 },
    as_reported: {}, time_ms: {}, worker: {}, recorded_by: "test", recorded_at: "2026-10-04T11:00:00Z" };
  const scoped = { ...base, read_scope: "subject", read_ended_at: base.ended_at,
    read_removed: [{ recorded_at: base.recorded_at, transcript_sha256: null,
      ended_at: "2026-10-04T23:00:00Z", record_sha256: "a".repeat(64) }] };
  const older = { ...base, subject: { kind: "goal", id: "neighbor" }, worker: { session_id: "shared" } };
  const newer = { ...older, tokens: { input: 2 }, recorded_at: "2026-10-04T12:00:00Z" };
  const otherWorkers = [
    { ...base, subject: { kind: "overhead", id: "overhead" }, transcript_sha256: "b".repeat(64) },
    { ...base, subject: { kind: "goal", id: "agent" }, worker: { session_id: "shared", agent_id: "agent" } }
  ];
  for (const record of [base, scoped, { ...scoped, worker: { agent_id: "unknown-session" } },
    { ...base, source: "reported" }]) {
    assert.deepEqual(validate(record, schema), [], "legacy and identityless witness forms remain admitted");
    for (const merged of [[older, newer, ...otherWorkers, record], [record, ...otherWorkers, newer, older]]) {
      assert.deepEqual(new Set(currentRecords(merged).records), new Set([newer, ...otherWorkers, record]));
    }
    const root = fixtureDir("gdd-usage-no-identity-");
    const paths = [older, newer, ...otherWorkers, record].map((r) => writeUsageRecord(processRoot, root, r).path);
    const bytes = paths.map((path) => readFileSync(path));
    assert.deepEqual(new Set(readUsageRecords(processRoot, root).records), new Set([newer, ...otherWorkers, record]));
    assert.deepEqual(readUsageRecords(processRoot, root).unreadable, []);
    assert.deepEqual(paths.map((path) => readFileSync(path)), bytes, "aggregation leaves all ledger bytes unchanged");
  }
  const empty = { ...scoped, read_empty: true, tokens: {}, as_reported: {}, time_ms: {} };
  assert.deepEqual(validate(empty, schema), []);
  assert.deepEqual(currentRecords([empty, newer]).records, [newer], "identityless empty markers contribute no usage");
});

// verifies: B-0b44d963
test("closed usage objects refuse names inherited by ordinary objects", () => {
  const schema = { type: "object", properties: { cache_rewrite: { type: "object", properties: {
    cache_write_5m: { type: "integer" } }, additionalProperties: false } }, additionalProperties: false };
  for (const name of ["constructor", "toString", "__proto__", "hasOwnProperty"]) {
    const value = JSON.parse(`{"cache_rewrite":{"${name}":17}}`);
    assert.match(validate(value, schema).join("; "), /unexpected property/, name);
  }
});

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));
const NOW = "2026-09-29T12:00:00Z";
const FIXTURE_NONE = ["--input-form", "none|usage fixtures create goals only to attach usage records to them"];

function gdd(root, args, { now = NOW } = {}) {
  const result = spawnSync(process.execPath, [controller, "--workspace", root, "--actor", "agent", "--now", now, ...args],
    { encoding: "utf8", env: { ...process.env, GDD_GATES_RUNNING: "1" } });
  const out = result.stdout || result.stderr;
  try { return JSON.parse(out); } catch { return { ok: false, raw: out, stderr: result.stderr }; }
}

function git(root, ...args) {
  const result = spawnSync("git", ["-C", root, ...args], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

/** A fresh repository with one goal rooted in a defect. */
function fixture() {
  const root = fixtureDir("gdd-usage-");
  git(root, "init", "-q");
  git(root, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "base");
  assert.equal(gdd(root, ["init"]).ok, true);
  const captured = gdd(root, ["behavior", "capture", "--statement", "The probe prints nothing.", "--applies-to", "src/probe.mjs", "--defect", "it should print the time"]);
  assert.equal(captured.ok, true, JSON.stringify(captured));
  const started = gdd(root, ["goal", "start", "--title", "Probe run", "--outcome", "the probe prints the time", "--success", "the time is printed",
    "--slug", "probe", ...FIXTURE_NONE, "--from-defect", captured.behavior_id]);
  assert.equal(started.ok, true, JSON.stringify(started));
  return { root, goalId: started.goal_id };
}

const BASE = ["--provider", "claude", "--model", "claude-opus-5-5", "--reasoning", "high", "--role", "coder",
  "--started", "2026-09-29T08:00:00Z", "--ended", "2026-09-29T09:00:00Z"];

function record(root, subject, extra = [], tokens = ["input=1000", "output=200"]) {
  return gdd(root, ["usage", "record", ...subject, ...BASE, ...tokens.flatMap((value) => ["--tokens", value]), ...extra]);
}

/** Every file under a directory, recursively, as paths relative to it. */
function filesUnder(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true }).map(String).filter((name) => statSync(join(dir, name)).isFile());
}

const eventsOf = (root, goalId) => readFileSync(join(root, ".gdd/goals", goalId, "events.jsonl"), "utf8");

// verifies: B-65f59e2d
test("usage record writes one file under .gdd/usage named by the hash of its content, source reported; the same command again writes nothing and says so", () => {
  const { root, goalId } = fixture();
  const first = record(root, ["--goal", goalId], ["--subject", "WORK-0001", "--turns", "12", "--tool-uses", "30"]);
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.equal(first.applied, true);
  assert.match(first.path, new RegExp(`^\\.gdd/usage/goal/${goalId}/[0-9a-f]{64}\\.json$`));
  assert.equal(first.path, `.gdd/usage/goal/${goalId}/${first.record_id}.json`);
  const stored = JSON.parse(readFileSync(join(root, first.path), "utf8"));
  assert.equal(stored.source, "reported");
  const usageSchema = JSON.parse(readFileSync(new URL("../schemas/usage.schema.json", import.meta.url), "utf8"));
  for (const extra of [{ read_scope: "unknown" }, { read_scope: "subject" }, { read_empty: true }, { read_ended_at: "2026-10-04T09:00:00Z" }]) {
    assert.ok(validate({ ...stored, ...extra }, usageSchema).length > 0, "unrecognized or reported replacement metadata is refused");
  }
  assert.equal(stored.backfilled, false);
  assert.deepEqual(stored.subject, { kind: "goal", id: goalId });
  assert.deepEqual(stored.tokens, { input: 1000, output: 200 });
  assert.equal(stored.node_id, "WORK-0001");
  assert.equal(stored.turns, 12);
  assert.equal(stored.tool_uses, 30);
  // A later run at another clock is the same record: who and when are not part of the name.
  const again = gdd(root, ["usage", "record", "--goal", goalId, ...BASE, "--tokens", "input=1000", "--tokens", "output=200",
    "--subject", "WORK-0001", "--turns", "12", "--tool-uses", "30"], { now: "2026-09-30T00:00:00Z" });
  assert.equal(again.ok, true, JSON.stringify(again));
  assert.equal(again.applied, false);
  assert.equal(again.record_id, first.record_id);
  assert.match(again.message, /already in the ledger; nothing was written/);
  assert.equal(filesUnder(join(root, ".gdd/usage")).length, 1);
  assert.equal(JSON.parse(readFileSync(join(root, first.path), "utf8")).recorded_at, NOW);
  // A different count is a different record.
  const other = record(root, ["--goal", goalId], [], ["input=1001", "output=200"]);
  assert.equal(other.applied, true);
  assert.notEqual(other.record_id, first.record_id);
});

// verifies: B-65f59e2d
test("usage record refuses invalid_value naming the value for each value outside its closed set, and missing_argument with no model", () => {
  const { root, goalId } = fixture();
  const cases = [
    [["--tokens", "input=5", "--tokens", "dollars=3"], "dollars=3"],
    [["--tokens", "input=-5"], "-5"],
    [["--tokens", "input=1.5"], "1.5"],
    [["--tokens", "input=five"], "five"],
    [["--tokens", "input=5", "--tokens", "input=6"], "input=6"],
  ];
  for (const [tokens, value] of cases) {
    const result = gdd(root, ["usage", "record", "--goal", goalId, ...BASE, ...tokens]);
    assert.equal(result.code, "invalid_value", JSON.stringify(result));
    assert.ok(result.message.includes(value), `${result.message} names ${value}`);
  }
  const swap = (flag, value) => {
    const args = [...BASE];
    args[args.indexOf(flag) + 1] = value;
    return gdd(root, ["usage", "record", "--goal", goalId, ...args, "--tokens", "input=5"]);
  };
  for (const [flag, value] of [["--provider", "openai"], ["--role", "reviewer"], ["--reasoning", "max"], ["--started", "2026-09-29 08:00"], ["--ended", "yesterday"]]) {
    const result = swap(flag, value);
    assert.equal(result.code, "invalid_value", `${flag} ${value}: ${JSON.stringify(result)}`);
    assert.ok(result.message.includes(value), `${result.message} names ${value}`);
  }
  const backwards = swap("--ended", "2026-09-29T07:59:59Z");
  assert.equal(backwards.code, "invalid_value");
  assert.ok(backwards.message.includes("2026-09-29T07:59:59Z"));
  const noModel = gdd(root, ["usage", "record", "--goal", goalId, ...BASE.filter((item, index) => item !== "--model" && BASE[index - 1] !== "--model"), "--tokens", "input=5"]);
  assert.equal(noModel.code, "missing_argument", JSON.stringify(noModel));
  assert.equal(swap("--model", "").code, "missing_argument");
  assert.equal(filesUnder(join(root, ".gdd/usage")).length, 0, "no refused record reached the ledger");
});

// verifies: B-65f59e2d
test("usage record accepts a record for a satisfied, accepted or cancelled goal, and for a plan and an idea, and appends no goal event", () => {
  const { root, goalId } = fixture();
  const goalPath = join(root, ".gdd/goals", goalId, "goal.json");
  for (const status of ["satisfied", "accepted", "cancelled"]) {
    const goal = JSON.parse(readFileSync(goalPath, "utf8"));
    goal.status = status;
    writeFileSync(goalPath, `${JSON.stringify(goal, null, 2)}\n`);
    const before = eventsOf(root, goalId);
    const result = record(root, ["--goal", goalId], ["--subject", `WORK-000${["satisfied", "accepted", "cancelled"].indexOf(status) + 1}`]);
    assert.equal(result.ok, true, `${status}: ${JSON.stringify(result)}`);
    assert.equal(result.applied, true);
    assert.equal(eventsOf(root, goalId), before, "no event appended");
    assert.equal(JSON.parse(readFileSync(goalPath, "utf8")).status, status, "status unchanged");
  }
  const plan = gdd(root, ["plan", "new", "--name", "probe-plan", "--concept", "Build the probe so it prints the time"]);
  assert.equal(plan.ok, true, JSON.stringify(plan));
  const planRecord = record(root, ["--plan", plan.plan], ["--role", "planner"]);
  assert.equal(planRecord.ok, true, JSON.stringify(planRecord));
  assert.match(planRecord.path, /^\.gdd\/usage\/plan\/[^/]+\/[0-9a-f]{64}\.json$/);
  const idea = gdd(root, ["idea", "capture", "--title", "probe idea", "--slug", "probe-idea", "--need", "The probe needs a clock."]);
  assert.equal(idea.ok, true, JSON.stringify(idea));
  const ideaRecord = record(root, ["--idea", idea.idea_id]);
  assert.equal(ideaRecord.ok, true, JSON.stringify(ideaRecord));
  assert.equal(ideaRecord.path.split("/").slice(0, 4).join("/"), `.gdd/usage/idea/${idea.idea_id}`);
  assert.equal(record(root, []).code, "missing_argument", "a record names exactly one subject");
  assert.equal(record(root, ["--goal", goalId, "--idea", idea.idea_id]).code, "missing_argument");
});

// verifies: B-7351557c
test("prices set refuses human_authorization_required without --approved-by; with it appends an entry; prices lists entries and every ledger (provider, model, type) with no price", () => {
  const { root, goalId } = fixture();
  record(root, ["--goal", goalId], [], ["input=1000", "output=200", "cache_read=50"]);
  const price = ["prices", "set", "--provider", "claude", "--model", "claude-opus-5-5", "--type", "input", "--per-million", "15", "--currency", "USD", "--effective", "2026-09-01"];
  const refused = gdd(root, price);
  assert.equal(refused.code, "human_authorization_required", JSON.stringify(refused));
  assert.equal(existsSync(join(root, ".gdd/prices.json")), false);
  const set = gdd(root, [...price, "--approved-by", "Tester"]);
  assert.equal(set.ok, true, JSON.stringify(set));
  const later = gdd(root, [...price.slice(0, -1), "2026-09-20", "--approved-by", "Tester"].map((item) => (item === "15" ? "12.5" : item)));
  assert.equal(later.ok, true, JSON.stringify(later));
  const table = JSON.parse(readFileSync(join(root, ".gdd/prices.json"), "utf8"));
  assert.equal(table.entries.length, 2, "an older entry stays");
  assert.deepEqual(table.entries.map((entry) => [entry.per_million, entry.effective_from, entry.approved_by]), [[15, "2026-09-01", "Tester"], [12.5, "2026-09-20", "Tester"]]);
  const listed = gdd(root, ["prices"]);
  assert.equal(listed.ok, true);
  assert.equal(listed.entries.length, 2);
  assert.deepEqual(listed.unpriced.map((item) => item.type).sort(), ["cache_read", "output"]);
  assert.ok(listed.unpriced.every((item) => item.provider === "claude" && item.model === "claude-opus-5-5"));
  for (const [flag, value] of [["--type", "dollars"], ["--provider", "Bad_Provider"], ["--per-million", "-1"], ["--currency", "usd"], ["--effective", "2026-02-30"]]) {
    const args = [...price, "--approved-by", "Tester"];
    args[args.indexOf(flag) + 1] = value;
    const result = gdd(root, args);
    assert.equal(result.code, "invalid_value", `${flag} ${value}: ${JSON.stringify(result)}`);
  }
});

// verifies: B-7351557c, B-94eddc2d
test("price corrections rank recording instants and retain append order for equal instants", () => {
  const base = { provider: "claude", model: "claude-opus-5-5", type: "input", effective_from: "2026-09-01" };
  const query = { ...base, endedMs: Date.parse("2026-09-29T09:00:00Z") };
  for (const [earlier, later] of [
    ["2026-09-29T12:02:00Z", "2026-09-29T12:02:00.500Z"],
    ["2026-09-29T12:02:00.0001Z", "2026-09-29T12:02:00.0009Z"],
    ["2026-09-29T12:02:00.00010Z", "2026-09-29T12:02:00.0001001Z"],
    ["2026-09-29T12:02:00.5Z", "2026-09-29T12:02:00.501Z"],
    ["2026-09-29T13:30:00Z", "2026-09-29T10:00:00-04:00"],
  ]) {
    const older = { ...base, per_million: 1, recorded_at: earlier };
    const correction = { ...base, per_million: 2, recorded_at: later };
    for (const entries of [[older, correction], [correction, older]]) {
      assert.equal(priceInForce(entries, query), correction, `${earlier} before ${later}`);
    }
    const effective = { ...older, effective_from: "2026-09-20" };
    assert.equal(priceInForce([effective, correction], query), effective, "effective date has priority over recording time");
    assert.equal(priceInForce([{ ...correction, effective_from: "2026-10-01" }, older], query), older, "future rates are excluded");
  }
  for (const recorded of ["2026-09-29T12:02:00Z", "2026-09-29T12:02:00.000Z", "2026-09-29T08:02:00-04:00"]) {
    const first = { ...base, per_million: 1, recorded_at: "2026-09-29T12:02:00Z" };
    const second = { ...base, per_million: 2, recorded_at: recorded };
    assert.equal(priceInForce([first, second], query), second);
    assert.equal(priceInForce([second, first], query), first);
  }
});

// verifies: B-7351557c, B-94eddc2d
test("cost uses a later same-second approved price correction", () => {
  const { root, goalId } = fixture();
  assert.equal(record(root, ["--goal", goalId], [], ["input=1000000"]).ok, true);
  const args = ["prices", "set", "--provider", "claude", "--model", "claude-opus-5-5", "--type", "input",
    "--currency", "USD", "--effective", "2026-09-01", "--approved-by", "Tester"];
  assert.equal(gdd(root, [...args, "--per-million", "1"], { now: "2026-09-29T12:02:00Z" }).ok, true);
  assert.equal(gdd(root, [...args, "--per-million", "2"], { now: "2026-09-29T12:02:00.500Z" }).ok, true);
  const table = readFileSync(join(root, ".gdd/prices.json"), "utf8");
  const sheet = gdd(root, ["cost", "--goal", goalId]);
  assert.equal(sheet.ok, true, JSON.stringify(sheet));
  assert.equal(sheet.worker_tokens.lines[0].price.per_million, 2);
  assert.equal(sheet.worker_tokens.lines[0].amount, 2);
  assert.deepEqual(sheet.worker_tokens.dollars, { amounts: { USD: 2 }, priced_lines: 1, unpriced_lines: 0 });
  assert.equal(readFileSync(join(root, ".gdd/prices.json"), "utf8"), table, "cost preserves both approved entries");
});

// verifies: B-7351557c
test("the sheet prices each count by the entry in force at the record's ended_at, prints no price where there is none, and states how many lines its total leaves out", () => {
  const { root, goalId } = fixture();
  const at = (ended) => ["--started", "2026-09-01T00:00:00Z", "--ended", ended];
  const early = gdd(root, ["usage", "record", "--goal", goalId, "--provider", "claude", "--model", "claude-opus-5-5", ...at("2026-09-10T00:00:00Z"), "--tokens", "input=1000000", "--tokens", "output=2000000"]);
  const late = gdd(root, ["usage", "record", "--goal", goalId, "--provider", "claude", "--model", "claude-opus-5-5", ...at("2026-09-25T00:00:00Z"), "--tokens", "input=1000000"]);
  const before = gdd(root, ["usage", "record", "--goal", goalId, "--provider", "claude", "--model", "claude-opus-5-5", "--started", "2026-08-01T00:00:00Z", "--ended", "2026-08-02T00:00:00Z", "--tokens", "input=1000000"]);
  for (const result of [early, late, before]) assert.equal(result.ok, true, JSON.stringify(result));
  const set = (perMillion, effective, model = "claude-opus-5-5") => assert.equal(gdd(root, ["prices", "set", "--provider", "claude", "--model", model,
    "--type", "input", "--per-million", perMillion, "--currency", "USD", "--effective", effective, "--approved-by", "Tester"]).ok, true);
  set("15", "2026-09-01");
  set("10", "2026-09-20");
  set("1", "2026-01-01", "claude-opus"); // a family name prices nothing: models match exactly
  const sheet = gdd(root, ["cost", "--goal", goalId]);
  assert.equal(sheet.ok, true, JSON.stringify(sheet));
  const lines = sheet.worker_tokens.lines;
  const find = (type, effective) => lines.find((line) => line.type === type && (line.price?.effective_from ?? null) === effective);
  assert.equal(find("input", "2026-09-01").count, 1000000);
  assert.equal(find("input", "2026-09-01").amount, 15);
  assert.equal(find("input", "2026-09-20").count, 1000000);
  assert.equal(find("input", "2026-09-20").amount, 10);
  assert.equal(find("input", null).count, 1000000, "a record ended before any entry took effect has no price");
  assert.equal(find("output", null).amount, null);
  assert.deepEqual(sheet.worker_tokens.dollars, { amounts: { USD: 25 }, priced_lines: 2, unpriced_lines: 2 });
  assert.equal(sheet.unknown.some((entry) => entry.measure === "worker_tokens"), false, "worker tokens are known once a record exists");
  const text = gdd(root, ["cost", "--goal", goalId, "--text"]).raw;
  assert.match(text, /no price/);
  assert.match(text, /dollars: 25 USD; leaves out 2 unpriced line\(s\)/);
  // No currency amount is stored anywhere but the price table.
  for (const name of filesUnder(join(root, ".gdd/usage"))) {
    const stored = readFileSync(join(root, ".gdd/usage", name), "utf8");
    assert.doesNotMatch(stored, /USD|per_million|amount|dollar/i, name);
  }
  for (const name of filesUnder(join(root, ".gdd/goals"))) {
    assert.doesNotMatch(readFileSync(join(root, ".gdd/goals", name), "utf8"), /USD|per_million|"amount"/, name);
  }
});

// verifies: B-7351557c
test("reported and read records are totalled apart, and a usage record or price entry outside its form is named unreadable and adds nothing", () => {
  const { root, goalId } = fixture();
  const made = record(root, ["--goal", goalId]);
  const readCopy = { ...JSON.parse(readFileSync(join(root, made.path), "utf8")), source: "read", tokens: { input: 7 }, as_reported: { input_tokens: 7 } };
  const dir = join(root, ".gdd/usage/goal", goalId);
  writeFileSync(join(dir, `${"a".repeat(64)}.json`), `${JSON.stringify(readCopy)}\n`);
  writeFileSync(join(dir, `${"b".repeat(64)}.json`), "{ not json");
  writeFileSync(join(dir, `${"c".repeat(64)}.json`), `${JSON.stringify({ ...readCopy, tokens: { input: 7, dollars: 3 } })}\n`);
  mkdirSync(join(root, ".gdd"), { recursive: true });
  writeFileSync(join(root, ".gdd/prices.json"), `${JSON.stringify({ schema_version: "1.0", entries: [
    { provider: "claude", model: "claude-opus-5-5", type: "input", per_million: -3, currency: "USD", effective_from: "2026-01-01", approved_by: "T", recorded_at: NOW },
  ] })}\n`);
  const sheet = gdd(root, ["cost", "--goal", goalId]);
  assert.equal(sheet.ok, true, JSON.stringify(sheet));
  assert.deepEqual(sheet.worker_tokens.records, { read: 1, reported: 1 });
  assert.deepEqual(sheet.worker_tokens.totals, { read: { input: 7 }, reported: { input: 1000, output: 200 } });
  assert.ok(sheet.unreadable.some((entry) => entry.source.endsWith(`${"b".repeat(64)}.json`)));
  assert.ok(sheet.unreadable.some((entry) => entry.source.endsWith(`${"c".repeat(64)}.json`)));
  assert.ok(sheet.unreadable.some((entry) => entry.code === "unreadable_state" && entry.source === ".gdd/prices.json entries[0]"));
  assert.equal(sheet.worker_tokens.dollars.priced_lines, 0, "no dollar figure from an entry outside its form");
});

// verifies: B-6040138b
test("a goal's sheet shows its plan's and its idea's usage on their own lines with the number of goals sharing each, never split", () => {
  const { root } = fixture();
  const idea = gdd(root, ["idea", "capture", "--title", "probe idea", "--slug", "probe-idea", "--need", "The probe needs a clock."]);
  const peeled = gdd(root, ["idea", "to-plan", "--idea", idea.idea_id]);
  assert.equal(peeled.ok, true, JSON.stringify(peeled));
  const goal = JSON.parse(readFileSync(join(root, ".gdd/goals", readdirSync(join(root, ".gdd/goals"))[0], "goal.json"), "utf8"));
  goal.origin = { idea_id: idea.idea_id, plan: peeled.plan };
  writeFileSync(join(root, ".gdd/goals", goal.id, "goal.json"), `${JSON.stringify(goal, null, 2)}\n`);
  assert.equal(record(root, ["--plan", peeled.plan], ["--role", "planner"], ["input=300"]).ok, true);
  const sheet = gdd(root, ["cost", "--goal", goal.id]);
  assert.equal(sheet.ok, true, JSON.stringify(sheet));
  const plan = sheet.related.find((item) => item.kind === "plan");
  const ideaLine = sheet.related.find((item) => item.kind === "idea");
  assert.equal(plan.goals_sharing, 1);
  assert.deepEqual(plan.tokens.totals.reported, { input: 300 });
  assert.equal(ideaLine.tokens, null);
  assert.ok(sheet.unknown.some((entry) => entry.measure === "idea_tokens" && entry.subject === idea.idea_id));
  assert.equal(sheet.worker_tokens, null, "the plan's usage is not the goal's");
});

// verifies: B-6040138b
test("cost --release and --all print one row per goal and totals in which an unknown is counted and never added as zero", () => {
  const { root, goalId } = fixture();
  const captured = gdd(root, ["behavior", "capture", "--statement", "The second probe prints nothing.", "--applies-to", "src/probe2.mjs", "--defect", "it should print the date"]);
  const second = gdd(root, ["goal", "start", "--title", "Probe two", "--outcome", "the probe prints the date", "--success", "the date is printed",
    "--slug", "probe-two", ...FIXTURE_NONE, "--from-defect", captured.behavior_id]);
  assert.equal(second.ok, true, JSON.stringify(second));
  assert.equal(record(root, ["--goal", goalId], [], ["input=100"]).ok, true);
  const release = gdd(root, ["release", "create", "--name", "Probe release", "--goal", goalId, "--goal", second.goal_id]);
  assert.equal(release.ok, true, JSON.stringify(release));
  for (const args of [["--release", release.release_id], ["--all"]]) {
    const result = gdd(root, ["cost", ...args]);
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.deepEqual(result.rows.map((row) => row.goal_id).sort(), [goalId, second.goal_id].sort());
    const known = result.rows.find((row) => row.goal_id === goalId);
    const unknown = result.rows.find((row) => row.goal_id === second.goal_id);
    assert.deepEqual(known.tokens, { input: 100 });
    assert.equal(unknown.tokens, null);
    assert.equal(unknown.elapsed_to_last_satisfied_ms, null);
    assert.deepEqual(result.totals.tokens, { by_type: { input: { total: 100, known: 1, unknown: 1, partial: 0 } }, unknown: 1, by_source: { read: {}, reported: { input: 100 } } });
    assert.deepEqual(result.totals.elapsed_to_last_satisfied_ms, { total: 0, known: 0, unknown: 2 });
    const text = gdd(root, ["cost", ...args, "--text"]).raw;
    assert.match(text, /elapsed unknown/);
    assert.match(text, /1 goal\(s\) unknown/);
  }
  assert.equal(gdd(root, ["cost", "--goal", goalId, "--all"]).code, "invalid_value");
});

// verifies: B-7351557c
test("amounts are summed unrounded, so many small priced counts keep their cost; rounding happens only where an amount is printed", () => {
  const { root, goalId } = fixture();
  for (let index = 0; index < 100; index += 1) {
    const result = gdd(root, ["usage", "record", "--goal", goalId, "--provider", "codex", "--model", "sample", "--started", "2026-09-29T08:00:00Z",
      "--ended", `2026-09-29T09:${String(Math.floor(index / 60)).padStart(2, "0")}:${String(index % 60).padStart(2, "0")}Z`, "--tokens", "input=3"]);
    assert.equal(result.applied, true, JSON.stringify(result));
  }
  assert.equal(gdd(root, ["prices", "set", "--provider", "codex", "--model", "sample", "--type", "input", "--per-million", "0.15", "--currency", "USD",
    "--effective", "2026-09-01", "--approved-by", "Tester"]).ok, true);
  const sheet = gdd(root, ["cost", "--goal", goalId]);
  assert.equal(sheet.worker_tokens.totals.reported.input, 300);
  assert.ok(Math.abs(sheet.worker_tokens.dollars.amounts.USD - 0.000045) < 1e-12, String(sheet.worker_tokens.dollars.amounts.USD));
  assert.equal(sheet.worker_tokens.dollars.unpriced_lines, 0);
  const all = gdd(root, ["cost", "--all"]);
  assert.ok(Math.abs(all.totals.dollars.amounts.USD - 0.000045) < 1e-12);
  assert.match(gdd(root, ["cost", "--goal", goalId, "--text"]).raw, /dollars: 0\.000045 USD/);
});

// verifies: B-6040138b
test("a token type one goal gives and another does not is unknown for that goal in the totals, and a type some records lack is marked partial", () => {
  const { root, goalId } = fixture();
  const captured = gdd(root, ["behavior", "capture", "--statement", "The second probe prints nothing.", "--applies-to", "src/probe2.mjs", "--defect", "it should print the date"]);
  const second = gdd(root, ["goal", "start", "--title", "Probe two", "--outcome", "the probe prints the date", "--success", "the date is printed",
    "--slug", "probe-two", ...FIXTURE_NONE, "--from-defect", captured.behavior_id]);
  assert.equal(record(root, ["--goal", goalId], [], ["input=300"]).ok, true);
  assert.equal(record(root, ["--goal", second.goal_id], [], ["output=200", "input=5"]).ok, true);
  assert.equal(record(root, ["--goal", second.goal_id], ["--subject", "WORK-0002"], ["output=1"]).ok, true);
  const all = gdd(root, ["cost", "--all"]);
  assert.deepEqual(all.totals.tokens.by_type.output, { total: 201, known: 1, unknown: 1, partial: 0 });
  assert.deepEqual(all.totals.tokens.by_type.input, { total: 305, known: 2, unknown: 0, partial: 1 });
  assert.deepEqual(all.rows.find((row) => row.goal_id === second.goal_id).tokens_missing, { input: 1 });
  const text = gdd(root, ["cost", "--all", "--text"]).raw;
  assert.match(text, /output=201 \(1 goal\(s\) unknown\)/);
  assert.match(text, /input=305 \(0 goal\(s\) unknown, 1 partial\)/);
  const sheet = gdd(root, ["cost", "--goal", second.goal_id]);
  assert.deepEqual(sheet.worker_tokens.missing, { read: {}, reported: { input: 1 } });
  assert.match(gdd(root, ["cost", "--goal", second.goal_id, "--text"]).raw, /input unknown on 1 reported record\(s\): its total is partial/);
});

// verifies: B-65f59e2d, B-5bd1287f
test("a date-time the calendar does not have, or a time or offset out of range, is refused by usage record and unreadable on a stored record", () => {
  const { root, goalId } = fixture();
  for (const value of ["2026-02-30T00:00:00Z", "2026-02-29T00:00:00Z", "2026-13-01T00:00:00Z", "2026-09-29T24:00:00Z", "2026-09-29T08:60:00Z", "2026-09-29T08:00:60Z", "2026-09-29T08:00:00+24:00"]) {
    const result = gdd(root, ["usage", "record", "--goal", goalId, "--provider", "codex", "--model", "sample", "--started", value, "--ended", "2026-12-01T00:00:00Z", "--tokens", "input=1"]);
    assert.equal(result.code, "invalid_value", `${value}: ${JSON.stringify(result)}`);
    assert.ok(result.message.includes(value));
  }
  assert.equal(gdd(root, ["usage", "record", "--goal", goalId, "--provider", "codex", "--model", "sample", "--started", "2028-02-29T00:00:00+05:30",
    "--ended", "2028-02-29T23:59:59.5-12:00", "--tokens", "input=1"]).ok, true, "a leap day and in-range offsets are real times");
  const made = record(root, ["--goal", goalId]);
  const stored = JSON.parse(readFileSync(join(root, made.path), "utf8"));
  writeFileSync(join(root, made.path), `${JSON.stringify({ ...stored, ended_at: "2026-02-30T00:00:00Z" })}\n`);
  const sheet = gdd(root, ["cost", "--goal", goalId]);
  assert.ok(sheet.unreadable.some((entry) => entry.source === made.path), JSON.stringify(sheet.unreadable));
});

// verifies: B-7351557c
test("prices names a type whose only entry takes effect after every record as unpriced, as the cost sheet prints it", () => {
  const { root, goalId } = fixture();
  assert.equal(record(root, ["--goal", goalId], [], ["input=10", "output=5"]).ok, true);
  for (const [type, effective] of [["input", "2026-01-01"], ["output", "2027-01-01"]]) {
    assert.equal(gdd(root, ["prices", "set", "--provider", "claude", "--model", "claude-opus-5-5", "--type", type, "--per-million", "1", "--currency", "USD",
      "--effective", effective, "--approved-by", "Tester"]).ok, true);
  }
  const listed = gdd(root, ["prices"]);
  assert.deepEqual(listed.unpriced, [{ provider: "claude", model: "claude-opus-5-5", type: "output", reason: "no entry in force when a record ended" }]);
  assert.match(gdd(root, ["cost", "--goal", goalId, "--text"]).raw, /output\s+5\s+no price/);
});

// verifies: B-65f59e2d
test("a stray file where a subject directory belongs is named unreadable, never a crash", () => {
  const { root, goalId } = fixture();
  assert.equal(record(root, ["--goal", goalId]).ok, true);
  writeFileSync(join(root, ".gdd/usage/goal/.DS_Store"), "x");
  writeFileSync(join(root, ".gdd/usage/.DS_Store"), "x");
  const listed = gdd(root, ["prices"]);
  assert.equal(listed.ok, true, JSON.stringify(listed));
  assert.ok(listed.unreadable.some((entry) => entry.source === ".gdd/usage/goal/.DS_Store"));
  assert.equal(listed.unpriced.length, 2, "the real record is still read");
});

// verifies: B-6040138b
test("release and repository rows keep read and reported counts apart beside their sum", () => {
  const { root, goalId } = fixture();
  const made = record(root, ["--goal", goalId], [], ["cache_read=5"]);
  const stored = JSON.parse(readFileSync(join(root, made.path), "utf8"));
  writeFileSync(join(root, ".gdd/usage/goal", goalId, `${"d".repeat(64)}.json`), `${JSON.stringify({ ...stored, source: "read", tokens: { cache_read: 7 }, as_reported: { cache_read_input_tokens: 7 } })}\n`);
  const all = gdd(root, ["cost", "--all"]);
  const row = all.rows.find((item) => item.goal_id === goalId);
  assert.deepEqual(row.tokens, { cache_read: 12 });
  assert.deepEqual(row.tokens_by_source, { read: { cache_read: 7 }, reported: { cache_read: 5 } });
  assert.deepEqual(all.totals.tokens.by_source, { read: { cache_read: 7 }, reported: { cache_read: 5 } });
});

// verifies: B-7351557c
test("a type is partial only among records of the same provider's model: one provider's types say nothing of another's", () => {
  const { root, goalId } = fixture();
  assert.equal(record(root, ["--goal", goalId], [], ["cache_write_5m=4", "input=1"]).ok, true);
  assert.equal(gdd(root, ["usage", "record", "--goal", goalId, "--provider", "codex", "--model", "sample", "--started", "2026-09-29T08:00:00Z",
    "--ended", "2026-09-29T09:00:00Z", "--tokens", "cache_write=9", "--tokens", "input=2"]).ok, true);
  const sheet = gdd(root, ["cost", "--goal", goalId]);
  assert.deepEqual(sheet.worker_tokens.missing, { read: {}, reported: {} });
  assert.equal(record(root, ["--goal", goalId], ["--subject", "WORK-0001"], ["input=3"]).ok, true);
  assert.deepEqual(gdd(root, ["cost", "--goal", goalId]).worker_tokens.missing, { read: {}, reported: { cache_write_5m: 1 } });
});

// verifies: B-0b44d963, B-1567e544
test('fractional usage end ranking survives scoped writes and deletion witnesses', () => {
  const processRoot = fileURLToPath(new URL('..', import.meta.url));
  const early = '2026-10-04T09:00:00.0001Z', late = '2026-10-04T10:00:00.0009+01:00';
  const read = (id, end, input, hash) => ({ schema_version: '1.0', subject: { kind: 'goal', id },
    node_id: null, round: null, role: null, provider: 'claude', model: 'test', reasoning: null,
    source: 'read', backfilled: false, started_at: '2026-10-04T01:00:00Z', ended_at: end, tokens: { input },
    as_reported: {}, time_ms: {}, worker: { session_id: 'shared' }, transcript_sha256: hash.repeat(64),
    recorded_by: 'test', recorded_at: '2026-10-04T11:00:00Z' });
  const old = read('A', early, 10, 'a'), newer = read('A', late, 20, 'b');
  for (const order of [[old, newer], [newer, old]]) assert.deepEqual(currentRecords(order).records, [newer]);
  for (const empty of [false, true]) {
    const root = fixtureDir('gdd-fractional-end-');
    writeUsageRecord(processRoot, root, newer);
    const selected = read('A', early, 30, 'c'), neighbor = read('B', late, 40, 'c');
    const result = replaceWorkerReads(processRoot, root, empty ? [neighbor] : [selected, neighbor], { subject: { kind: 'goal', id: 'A' } });
    assert.equal(result.written[0].read_ended_at, late, 'the exact maximum worker end is stored');
    assert.equal(result.written[0].read_removed[0].ended_at, late, 'deleted-member witness retains exact end');
    for (const order of [[old, ...result.written], [...result.written, old]]) {
      assert.deepEqual(currentRecords(order).records, empty ? [] : result.written);
    }
  }
});

// verifies: B-7351557c, B-65f59e2d, B-dbffe079
test("prices set accepts custom provider names matching PROVIDER_NAME_PATTERN while usage record stays built-in only", () => {
  const { root, goalId } = fixture();
  const customPrice = gdd(root, [
    "prices", "set", "--provider", "custom-acp", "--model", "acme-1",
    "--type", "input", "--per-million", "2.5", "--currency", "USD",
    "--effective", "2026-10-01", "--approved-by", "Tester",
  ]);
  assert.equal(customPrice.ok, true, JSON.stringify(customPrice));
  assert.equal(customPrice.entry.provider, "custom-acp");
  const refusedUsage = gdd(root, [
    "usage", "record", "--goal", goalId, "--provider", "custom-acp", "--model", "acme-1",
    "--started", "2026-10-01T08:00:00Z", "--ended", "2026-10-01T08:01:00Z", "--tokens", "input=10",
  ]);
  assert.equal(refusedUsage.ok, false);
  assert.equal(refusedUsage.code, "invalid_value");
  assert.match(refusedUsage.message, /custom-acp/);
});
