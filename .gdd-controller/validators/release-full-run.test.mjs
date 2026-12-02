// Process designer: Rodney Willis
import { fixtureDir } from "./fixture-temp.mjs";
import { preTargetedCloseFixture } from "./legacy-close-fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { runAllTests } from "../lib/testruns.mjs";
import { isPackedFile, unpackRecord } from "../lib/run-pack.mjs";

/** A stored run record as the reader returns it: packed files are unpacked. */
function storedRecord(path) {
  const stored = JSON.parse(readFileSync(path, "utf8"));
  return isPackedFile(stored) ? unpackRecord(stored) : stored;
}

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));
// An orchestrator's GDD_CERTIFICATION_CONFIG pins one real certification; every
// fixture here certifies with --manual, so it must not inherit that one.
delete process.env.GDD_CERTIFICATION_CONFIG;
function gdd(root, args, fault = null, locks = []) {
  const preload = fault ? ["--import", `data:text/javascript,${encodeURIComponent(`import fs from 'node:fs'; import {syncBuiltinESMExports} from 'node:module'; const rename=fs.renameSync; let fired=false; fs.renameSync=(from,to,...rest)=>{if(!fired && String(to)===${JSON.stringify(fault)}){fired=true;fs.writeFileSync(${JSON.stringify(join(root, "locks-observed.json"))},JSON.stringify(${JSON.stringify(locks)}.map(path=>fs.existsSync(path))));throw new Error('fixture write failure');}return rename(from,to,...rest);}; syncBuiltinESMExports();`)}`] : [];
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(process.execPath, [...preload, controller, "--workspace", root, "--actor", "tester", ...args], { encoding: "utf8", env });
  assert.ok(result.stdout, result.stderr);
  return JSON.parse(result.stdout);
}
function git(root, ...args) {
  const result = spawnSync("git", ["-C", root, ...args], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}
function commit(root) {
  git(root, "add", ".");
  // Run records are git-ignored, so a run can leave nothing to commit.
  if (git(root, "status", "--short") !== "") git(root, "commit", "-qm", "fixture baseline");
  return git(root, "rev-parse", "HEAD");
}
function fixture(t, count = 1, branchClose = false, changedPath = null, kind = null) {
  const root = fixtureDir("gdd-release-full-");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.equal(gdd(root, ["init"]).ok, true);
  git(root, "init", "-q", "--initial-branch=main");
  git(root, "config", "user.name", "Fixture");
  git(root, "config", "user.email", "fixture@example.invalid");
  if (branchClose) {
    commit(root);
    git(root, "branch", "integration");
    git(root, "checkout", "-qb", "original-close");
  }
  const members = [];
  for (let i = 0; i < count; i++) {
    const b = gdd(root, ["behavior", "capture", "--statement", `Fixture rule ${i} is broken.`, "--applies-to", `src/${i}.mjs`, "--defect", "fixture defect"]);
    const started = gdd(root, ["goal", "start", "--title", `Member ${i}`, "--outcome", "The fixture works", "--success", "It works", "--from-defect", b.behavior_id, "--input-form", "none|This fixture consumes no external input"]);
    assert.equal(started.ok, true, JSON.stringify(started));
    const goal = started.goal_id;

    gdd(root, ["behavior", "amend", "--behavior", b.behavior_id, "--resolves-defect", "--statement", `Fixture rule ${i} works.`]);
    gdd(root, ["evidence", "record", "--goal", goal, "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "Fixture passed"]);
    gdd(root, ["evidence", "record", "--goal", goal, "--subject", goal, "--kind", "certification", "--manual", "--approved-by", "Rodney Willis", "--basis", "verified", "--certifier", "fixture person", "--producer", "fixture/reasoning", "--verdict", "pass", "--summary", "Fixture certified"]);
    preTargetedCloseFixture(root, ["goal", "close", "--goal", goal]);
    const closed = gdd(root, ["goal", "close", "--goal", goal]);
    assert.equal(closed.ok, true, JSON.stringify(closed));
    if (changedPath) {
      // Seed a historical closing graph, just as the attribution fixtures below
      // seed close-time behavior lists; production reads this committed snapshot.
      const path = join(root, `.gdd/goals/${goal}/graph.json`);
      const graph = JSON.parse(readFileSync(path, "utf8"));
      const at = graph.nodes[0].created_at;
      graph.nodes.push({ id: "SRC-0001", type: "source_change", title: changedPath, status: "done",
        attributes: { paths: [changedPath] }, created_at: at, updated_at: at });
      graph.next_sequences.SRC = 2;
      writeFileSync(path, JSON.stringify(graph));
    }
    members.push({ goal, behavior: b.behavior_id });
  }
  const rel = gdd(root, ["release", "create", "--name", "Full run fixture", ...(kind ? ["--kind", kind] : []), ...members.flatMap(m => ["--goal", m.goal])]).release_id;
  // Release membership clears prior landing; composition fixtures begin after
  // members have landed at their release integration destination.
  for (const { goal } of members) preTargetedCloseFixture(root, ["next", "--goal", goal]);
  // These fixtures isolate composition checks after landing; landing.test.mjs
  // exercises the real merge, cleanup and release-land prerequisite.
  const releasePath = join(root, `.gdd/releases/${rel}.json`);
  const release = JSON.parse(readFileSync(releasePath));
  release.landed_at = release.created_at;
  writeFileSync(releasePath, JSON.stringify(release, null, 2) + "\n");
  const head = commit(root);
  return { root, members, rel, head };
}
function ci(head, verdict = "pass") { return ["--ci-run", "https://ci.example.invalid/run/1", "--ci-commit", head, "--ci-verdict", verdict]; }
function verify(f, flags = []) { return gdd(f.root, ["release", "verify", "--release", f.rel, "--summary", "Full suite observed", ...flags]); }
function runRecord(f, overrides = {}) {
  const id = "RUN-20261011T120000Z-aaaaaaaa";
  const record = { schema_version: "2.0", id, kind: "all", commit: f.head, dirty: false, started_at: "2026-10-11T12:00:00Z", duration_ms: 0,
    groups: [], unconfigured: [], static_annotation_coverage: { declarations: 0, annotated: 0, unannotated: 0, explicit_none: 0, diagnostics: [] }, ...overrides };
  mkdirSync(join(f.root, ".gdd/test-runs"), { recursive: true });
  writeFileSync(join(f.root, `.gdd/test-runs/${id}.json`), JSON.stringify(record));
  return id;
}

function failedRun(f, behaviors, fileDefects = false) {
  mkdirSync(join(f.root, "test"), { recursive: true });
  writeFileSync(join(f.root, "test/failure.test.mjs"), `import test from 'node:test';\n// verifies: ${behaviors.length ? behaviors.join(", ") : "none -- Controller routing fixture without a behavior claim"}\ntest('fixture failure', () => { throw new Error('fixture'); });\n`);
  const reporter = new URL("../lib/node-test-reporter.mjs", import.meta.url).href;
  assert.equal(gdd(f.root, ["test", "configure", "--pattern", "test/**", "--command", `node --test --test-reporter='${reporter}' {files}`, "--results", "node", "--approved-by", "tester"]).ok, true);
  f.head = commit(f.root);
  const nested = process.env.NODE_TEST_CONTEXT;
  delete process.env.NODE_TEST_CONTEXT;
  let result;
  try {
    if (fileDefects) {
      const observed = gdd(f.root, ["test", "all"]);
      result = { record: storedRecord(join(f.root, observed.path)), passed: observed.passed, logPath: observed.log };
    } else result = runAllTests(f.root, fileURLToPath(new URL("..", import.meta.url)), { now: "2026-10-11T12:00:00Z" });
  }
  finally { if (nested !== undefined) process.env.NODE_TEST_CONTEXT = nested; }
  assert.equal(result.passed, false);
  assert.equal(result.record.dirty, false);
  if (behaviors.length) assert.equal(result.record.groups[0].invocations[0].instances[0]?.binding.status, "bound", JSON.stringify(result.record.groups) + readFileSync(join(f.root, result.logPath), "utf8"));
  commit(f.root);
  return result.record.id;
}

// verifies: B-01638939
test("release-run verification examples execute controller-owned full-suite verification", async t => {
  const text = readFileSync(new URL("../interfaces/commands/ro-run.md", import.meta.url), "utf8");
  const examples = [...text.matchAll(/```bash\s+([\s\S]*?)```/g)]
    .map(match => match[1].replace(/\\\n\s*/g, " ").trim())
    .filter(command => command.startsWith("./gdd release verify "));
  assert.ok(examples.length > 0, "ro-run needs an executable verification example");
  for (const example of examples) {
    // verifies: B-01638939
    await t.test(example, t => {
      const f = fixture(t);
      mkdirSync(join(f.root, "test"), { recursive: true });
      writeFileSync(join(f.root, "test/composition.test.mjs"), "import test from 'node:test';\n// verifies: none -- executable release documentation fixture\ntest('composition probe', () => {});\n");
      const reporter = new URL("../lib/node-test-reporter.mjs", import.meta.url).href;
      assert.equal(gdd(f.root, ["test", "configure", "--pattern", "test/**", "--command", `node --test --test-reporter='${reporter}' {files}`, "--results", "node", "--approved-by", "tester"]).ok, true);
      f.head = commit(f.root);
      const args = example.replace("<REL-ID>", f.rel).match(/"[^"]*"|\S+/g)
        .slice(1).map(token => token.replace(/^"|"$/g, ""));
      const result = gdd(f.root, args);
      assert.equal(result.ok, true, JSON.stringify(result));
      const observed = result.release.composition_evidence.at(-1);
      assert.equal(observed.full_run.source, "gdd");
      assert.equal(observed.full_run.commit, f.head);
      assert.equal(observed.verdict, "pass");
      assert.equal(observed.counts.pass, 1);
    });
  }
});

// verifies: B-8d4fc5be
test("release failures reach members through their committed changed test paths", t => {
  const f = fixture(t, 1, false, "test/failure.test.mjs");
  failedRun(f, []);
  const result = verify(f);
  assert.equal(result.ok, true, JSON.stringify(result));
  const graph = JSON.parse(readFileSync(join(f.root, `.gdd/goals/${f.members[0].goal}/graph.json`), "utf8"));
  assert.ok(graph.nodes.some(node => node.type === "finding" && node.attributes.owner === "coder" && node.attributes.blocking));
  assert.equal(gdd(f.root, ["status", "--goal", f.members[0].goal]).status, "blocked");
});

// verifies: B-8d4fc5be
test("release verification refuses stale surfaces before suite run and records remaining process-source gates", t => {
  const f = fixture(t);
  writeFileSync(join(f.root, ".gdd-source.json"), JSON.stringify({ process_source: ".gdd-controller" }));
  commit(f.root);
  const missingSurfaces = verify(f);
  assert.equal(missingSurfaces.ok, false, JSON.stringify(missingSurfaces));
  assert.equal(missingSurfaces.code, "surfaces_stale", JSON.stringify(missingSurfaces));

  assert.equal(gdd(f.root, ["surfaces", "build"]).ok, true);
  mkdirSync(join(f.root, "test"), { recursive: true });
  writeFileSync(join(f.root, "test/ci-gate.test.mjs"), `// governs: ${f.members[0].behavior}\nimport test from 'node:test';\n// verifies: none\ntest('passes', () => {});\n`);
  const reporter = new URL("../lib/node-test-reporter.mjs", import.meta.url).href;
  assert.equal(gdd(f.root, ["test", "configure", "--pattern", "test/**", "--command", `node --test --test-reporter='${reporter}' {files}`, "--results", "node", "--approved-by", "tester"]).ok, true);
  commit(f.root);
  const result = verify(f);
  assert.equal(result.ok, true, JSON.stringify(result));
  const entry = result.release.composition_evidence.at(-1);
  assert.deepEqual(entry.gates.map(gate => gate.name), ["surfaces check", "validate.mjs --ci"]);
  assert.equal(entry.gates[0].verdict, "pass");
  assert.equal(entry.gates[1].verdict, "fail", "ci validator catches governs: comment in test file");
  assert.equal(entry.verdict, "fail");
  assert.equal(result.release.findings.at(-1).owner, "person");
});

// verifies: B-8d4fc5be
test("historical reported composition needs a fresh controller verification", t => {
  const f = fixture(t);
  assert.equal(verify(f).ok, true);
  const path = join(f.root, `.gdd/releases/${f.rel}.json`);
  const release = JSON.parse(readFileSync(path, "utf8"));
  const entry = release.composition_evidence.at(-1);
  entry.full_run.source = "ci_reference";
  entry.full_run.id_or_url = "https://ci.example.invalid/historical";
  delete entry.counts;
  delete entry.gates;
  writeFileSync(path, JSON.stringify(release));
  assert.equal(gdd(f.root, ["release", "ready", "--release", f.rel]).code, "composition_unverified");
});

// verifies: B-8d4fc5be
test("release verify refuses supplied sources and partial scopes without mutation", t => {
  const f = fixture(t);
  const path = join(f.root, `.gdd/releases/${f.rel}.json`);
  const before = readFileSync(path, "utf8");
  for (const flags of [["--full-run", "RUN-bad"], ["--ci-run", "unknown"], ci(f.head), ["--verdict", "unknown"], ["--path", "test/"]]) {
    assert.equal(verify(f, flags).code, "invalid_value");
  }
  assert.equal(readFileSync(path, "utf8"), before);
});

// verifies: B-8d4fc5be
test("release verification refuses a dirty integration tree", t => {
  const f = fixture(t);
  writeFileSync(join(f.root, "dirty.mjs"), "export {};\n");
  assert.equal(verify(f).code, "full_run_unreadable");
});

// verifies: B-8d4fc5be, B-64c869dd
test("a full run whose entries share one native suite command covers the whole configured suite", t => {
  const f = fixture(t);
  mkdirSync(join(f.root, "test"), { recursive: true });
  writeFileSync(join(f.root, "test/a.test.mjs"), "export {};\n");
  writeFileSync(join(f.root, "b.test-support.mjs"), "export {};\n");
  for (const pattern of ["test/**", "**/*.test-support.*"]) {
    assert.equal(gdd(f.root, ["test", "configure", "--pattern", pattern, "--coarse-command", "node -e 0", "--approved-by", "tester"]).ok, true);
  }
  f.head = commit(f.root);
  const observed = gdd(f.root, ["test", "all"]);
  assert.equal(observed.passed, true, JSON.stringify(observed));
  const record = storedRecord(join(f.root, observed.path));
  assert.deepEqual(record.groups.map(group => group.pattern), ["test/** + **/*.test-support.*"]);
  commit(f.root);
  const result = verify(f);
  assert.equal(result.ok, true, JSON.stringify(result));
});

// verifies: B-8d4fc5be
test("one-member releases require an executed full run and dry runs write nothing", t => {
  const f = fixture(t);
  assert.equal(gdd(f.root, ["release", "ready", "--release", f.rel]).code, "composition_unverified");
  assert.equal(verify(f, ["--dry-run"]).applied, false);
  const result = verify(f);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.release.composition_evidence.at(-1).full_run.source, "gdd");
  assert.equal(gdd(f.root, ["release", "ready", "--release", f.rel]).ok, true);
});

// verifies: B-8d4fc5be
test("release refuses members whose closing record is not merged", t => {
  const f = fixture(t);
  git(f.root, "checkout", "-qb", "unmerged");
  const path = join(f.root, `.gdd/goals/${f.members[0].goal}/events.jsonl`);
  const original = readFileSync(path, "utf8");
  const events = original.trim().split("\n").map(JSON.parse);
  events.findLast(e => e.type === "goal.satisfied").timestamp = "2026-10-11T12:01:00Z";
  writeFileSync(path, events.map(e => JSON.stringify(e)).join("\n") + "\n");
  commit(f.root);
  git(f.root, "checkout", "-q", "-");
  writeFileSync(path, events.map(e => JSON.stringify(e)).join("\n") + "\n");
  assert.equal(verify(f).code, "member_not_merged");
});

// verifies: B-8d4fc5be
test("release verify finds a closing observation a merge resolution rewrote", t => {
  const f = fixture(t);
  const relative = `.gdd/goals/${f.members[0].goal}/events.jsonl`;
  const path = join(f.root, relative);
  const events = readFileSync(path, "utf8").trim().split("\n").map(JSON.parse);
  const closing = events.findLast(event => event.type === "goal.satisfied");
  // Both sides touch the closing line, so the merge has to resolve it by hand.
  git(f.root, "checkout", "-qb", "member-branch");
  closing.payload.fixture_note = "branch";
  writeFileSync(path, events.map(event => JSON.stringify(event)).join("\n") + "\n");
  commit(f.root);
  git(f.root, "checkout", "-q", "main");
  closing.payload.fixture_note = "trunk";
  writeFileSync(path, events.map(event => JSON.stringify(event)).join("\n") + "\n");
  commit(f.root);
  const merge = spawnSync("git", ["-C", f.root, "merge", "--no-commit", "member-branch"], { encoding: "utf8" });
  assert.notEqual(merge.status, 0, "the closing line should conflict");
  // Resolve it the way a person does, with a writer that escapes non-ASCII, so
  // the committed bytes differ from the controller's own JSON.stringify.
  closing.payload.fixture_note = "resolved \u2019";
  const resolved = events.map(event => JSON.stringify(event).replace(/\u2019/g, "\\u2019")).join("\n") + "\n";
  assert.ok(!resolved.includes(JSON.stringify(closing)), "the pickaxe must not be able to find these bytes");
  writeFileSync(path, resolved);
  git(f.root, "add", ".");
  git(f.root, "commit", "-qm", "merge the member branch");
  f.head = git(f.root, "rev-parse", "HEAD");
  const result = verify(f);
  assert.equal(result.ok, true, JSON.stringify(result));
});

for (const merged of [true, false]) {
  // verifies: B-8d4fc5be
  test(`release ${merged ? "recognizes merged" : "refuses unmerged"} closing records in event logs exceeding 20 MiB`, t => {
    const f = fixture(t);
    if (!merged) git(f.root, "checkout", "-qb", "large-unmerged");
    const path = join(f.root, `.gdd/goals/${f.members[0].goal}/events.jsonl`);
    const events = readFileSync(path, "utf8").trim().split("\n").map(JSON.parse);
    // Keep the exact closing observation unique to the large committed log.
    events.findLast(event => event.type === "goal.satisfied").timestamp = "2026-10-11T12:02:00Z";
    events[0].payload.fixture_padding = "x".repeat(21 * 1024 * 1024);
    const content = events.map(event => JSON.stringify(event)).join("\n") + "\n";
    assert.ok(Buffer.byteLength(content) > 20 * 1024 * 1024);
    writeFileSync(path, content);
    f.head = commit(f.root);
    if (!merged) {
      git(f.root, "checkout", "-q", "-");
      writeFileSync(path, content);
    }
    const result = verify(f);
    if (merged) assert.equal(result.ok, true, JSON.stringify(result));
    else assert.equal(result.code, "member_not_merged", JSON.stringify(result));
  });
}

// verifies: B-8d4fc5be
test("a merged closing observation cannot substitute for an unmerged close-time code commit", t => {
  const f = fixture(t);
  git(f.root, "checkout", "-qb", "unmerged-code");
  writeFileSync(join(f.root, "unmerged.txt"), "unmerged code");
  const codeCommit = commit(f.root);
  git(f.root, "checkout", "-q", "-");
  const path = join(f.root, `.gdd/goals/${f.members[0].goal}/events.jsonl`);
  const events = readFileSync(path, "utf8").trim().split("\n").map(JSON.parse);
  events.findLast(event => event.type === "goal.satisfied").payload.head_commit = codeCommit;
  writeFileSync(path, events.map(event => JSON.stringify(event)).join("\n") + "\n");
  f.head = commit(f.root);
  const releasePath = join(f.root, `.gdd/releases/${f.rel}.json`);
  const before = readFileSync(releasePath, "utf8");
  assert.equal(verify(f).code, "member_not_merged");
  assert.equal(readFileSync(releasePath, "utf8"), before);
});

for (const mode of ["cherry-pick", "squash"]) {
  for (const source of ["fresh", "prior-run"]) {
    // verifies: B-8d4fc5be
    test(`release recognizes ${mode} closing observations with ${source} full runs while the original branch remains`, t => {
      const f = fixture(t, 1, true);
      const original = f.head;
      git(f.root, "checkout", "-q", "integration");
      writeFileSync(join(f.root, "unrelated.txt"), "integration work");
      commit(f.root);
      if (mode === "cherry-pick") git(f.root, "cherry-pick", original);
      else {
        git(f.root, "merge", "--squash", "original-close");
        git(f.root, "commit", "-qm", "integrate member");
      }
      f.head = git(f.root, "rev-parse", "HEAD");
      assert.notEqual(f.head, original);
      assert.equal(spawnSync("git", ["-C", f.root, "merge-base", "--is-ancestor", original, "HEAD"]).status, 1);
      const events = readFileSync(join(f.root, `.gdd/goals/${f.members[0].goal}/events.jsonl`), "utf8").trim().split("\n").map(JSON.parse);
      const closed = events.findLast(event => event.type === "goal.satisfied");
      assert.equal(spawnSync("git", ["-C", f.root, "merge-base", "--is-ancestor", closed.payload.head_commit, "HEAD"]).status, 0);
      let flags = [];
      if (source === "prior-run") {
        const run = gdd(f.root, ["test", "all"]);
        assert.equal(run.ok, true, JSON.stringify(run));
        assert.equal(run.passed, true, JSON.stringify(run));
        commit(f.root);
        flags = [];
      }
      // The fixture starts after release landing: its composed baseline must
      // actually be on main even when the member's original branch remains.
      git(f.root, "update-ref", "refs/heads/main", git(f.root, "rev-parse", "HEAD"));
      const result = verify(f, flags);
      assert.equal(result.ok, true, JSON.stringify(result));
      assert.equal(gdd(f.root, ["release", "ready", "--release", f.rel]).ok, true);
      assert.equal(git(f.root, "rev-parse", "original-close"), original);
    });
  }
}

// verifies: B-8d4fc5be, B-5d9ebcff
test("full-run failure routes behavior-only overlap to the latest satisfied member, records attribution notes, files accepted defects without polluting unrouted behaviors, and replays safely", t => {
  const f = fixture(t, 3);
  const [a, b, accepted] = f.members;
  // Freeze a shared reached behavior on both closing observations.
  for (const member of f.members) {
    const path = join(f.root, `.gdd/goals/${member.goal}/events.jsonl`);
    const events = readFileSync(path, "utf8").trim().split("\n").map(JSON.parse);
    events.findLast(e => e.type === "goal.satisfied").payload.governing_behaviors = [member === accepted ? accepted.behavior : a.behavior];
    writeFileSync(path, events.map(e => JSON.stringify(e)).join("\n") + "\n");
  }
  // This historical fixture starts after landing; this case exercises failure routing.
  const acceptedPath = join(f.root, `.gdd/goals/${accepted.goal}/goal.json`);
  const acceptedSnapshot = JSON.parse(readFileSync(acceptedPath, "utf8"));
  acceptedSnapshot.landed_at = acceptedSnapshot.updated_at;
  writeFileSync(acceptedPath, JSON.stringify(acceptedSnapshot));
  assert.equal(gdd(f.root, ["goal", "accept", "--goal", accepted.goal, "--approved-by", "fixture person"]).ok, true);
  const outside = gdd(f.root, ["behavior", "capture", "--statement", "An unrelated fixture rule holds.", "--applies-to", "other.mjs"]).behavior_id;
  const outsidePath = join(f.root, `.gdd/behaviors/${outside}.json`);
  const outsideBefore = readFileSync(outsidePath, "utf8");
  const id = failedRun(f, [a.behavior, accepted.behavior, outside]);
  const preview = verify(f, ["--dry-run"]);
  assert.equal(preview.ok, true, JSON.stringify(preview));
  assert.equal(gdd(f.root, ["status", "--goal", a.goal]).status, "satisfied");
  const result = verify(f);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(result.reopened.map(item => item.goal_id), [b.goal]);
  assert.equal(gdd(f.root, ["status", "--goal", a.goal]).status, "satisfied");
  assert.deepEqual(result.attribution_notes, [
    {
      goal_id: a.goal,
      owner_goal_id: b.goal,
      reason: "single_owner_routed",
      failing_behaviors: [a.behavior, accepted.behavior, outside].sort(),
      failing_tests: ["fixture failure"],
    },
  ]);
  const bGraph = JSON.parse(readFileSync(join(f.root, `.gdd/goals/${b.goal}/graph.json`), "utf8"));
  assert.ok(bGraph.nodes.some(node => node.type === "finding" && node.attributes.owner === "coder" && node.attributes.blocking), JSON.stringify(bGraph.nodes.filter(node => node.type === "finding")));
  assert.deepEqual(result.unrouted, [outside]);
  assert.deepEqual(result.defects_filed.map(item => item.behavior_id), [accepted.behavior]);
  assert.equal(JSON.parse(readFileSync(outsidePath, "utf8")).defect, undefined, "unrouted failure must never file a behavior defect");
  assert.equal(readFileSync(outsidePath, "utf8"), outsideBefore);
  assert.equal(gdd(f.root, ["status", "--goal", accepted.goal]).status, "accepted");
  assert.equal(result.release.composition_evidence.at(-1).verdict, "fail");
  const replay = verify(f);
  assert.equal(replay.replayed, true, JSON.stringify(replay));
  assert.equal(gdd(f.root, ["release", "ready", "--release", f.rel]).code, "release_no_longer_satisfied");
});

// verifies: B-8d4fc5be
test("an executed failure blocks readiness and a later pass clears it; HEAD movement invalidates the pass", t => {
  const f = fixture(t, 2);
  failedRun(f, []);
  assert.equal(verify(f).ok, true);
  assert.equal(gdd(f.root, ["release", "ready", "--release", f.rel]).code, "composition_unverified");
  writeFileSync(join(f.root, "test/failure.test.mjs"), "import test from 'node:test';\n// verifies: none -- Controller routing fixture without a behavior claim\ntest('repaired integration', () => {});\n");
  commit(f.root);
  const passed = verify(f);
  assert.equal(passed.ok, true, JSON.stringify(passed));
  assert.equal(passed.release.composition_evidence.at(-1).verdict, "pass");
  assert.equal(passed.release.findings.at(-1).status, "resolved");
  writeFileSync(join(f.root, "change.txt"), "another commit");
  commit(f.root);
  assert.equal(gdd(f.root, ["release", "ready", "--release", f.rel]).code, "full_run_wrong_commit");
});

// verifies: B-19be614b
test("a passing verify on a batch whose members are satisfied and landed stores complete once, a failing one leaves it planned, and nothing offers ready or deploy", t => {
  const f = fixture(t, 2, false, null, "batch");
  failedRun(f, []);
  assert.equal(verify(f).ok, true);
  const readStatus = () => {
    const listed = gdd(f.root, ["releases"]).releases.find(row => row.id === f.rel);
    const status = gdd(f.root, ["release", "status", "--release", f.rel]);
    return { listed: [listed.kind, listed.status], status: [status.kind, status.status] };
  };
  assert.deepEqual(readStatus(), { listed: ["batch", "planned"], status: ["batch", "planned"] });
  writeFileSync(join(f.root, "test/failure.test.mjs"), "import test from 'node:test';\n// verifies: none -- Controller routing fixture without a behavior claim\ntest('repaired integration', () => {});\n");
  commit(f.root);
  const passed = verify(f);
  assert.equal(passed.ok, true, JSON.stringify(passed));
  assert.equal(passed.release.status, "complete");
  assert.ok(passed.changes.includes(`~batch ${f.rel} planned -> complete`), JSON.stringify(passed.changes));
  commit(f.root);
  assert.deepEqual(readStatus(), { listed: ["batch", "complete"], status: ["batch", "complete"] });
  // Stored once: a later passing run at a new HEAD leaves it complete.
  writeFileSync(join(f.root, "change.txt"), "another commit");
  commit(f.root);
  const again = verify(f);
  assert.equal(again.ok, true, JSON.stringify(again));
  assert.equal(again.release.status, "complete");
  assert.ok(!again.changes.some(line => line.includes("-> complete")));
  for (const { goal } of f.members) {
    const next = gdd(f.root, ["next", "--goal", goal, "--json"]);
    assert.doesNotMatch(JSON.stringify(next), /release (ready|deploy)/, JSON.stringify(next));
    const accepted = gdd(f.root, ["goal", "accept", "--goal", goal, "--approved-by", "Fixture Person"]);
    assert.equal(accepted.ok, true, JSON.stringify(accepted));
  }
});

// verifies: B-19be614b
test("next lands each satisfied batch member and then selects the batch's release verify, none needing a person, and stops offering it once the batch is complete", t => {
  const f = fixture(t, 2, false, null, "batch");
  // Landing needs no person only under the repository's standing merge grant.
  assert.equal(gdd(f.root, ["autonomy", "merge", "enable", "--approved-by", "Fixture Person"]).ok, true);
  const landed = goal => {
    const path = join(f.root, `.gdd/goals/${goal}/goal.json`);
    const snapshot = JSON.parse(readFileSync(path, "utf8"));
    return Boolean(snapshot.landed_at);
  };
  const setLanded = (goal, value) => {
    const path = join(f.root, `.gdd/goals/${goal}/goal.json`);
    const snapshot = JSON.parse(readFileSync(path, "utf8"));
    if (value) snapshot.landed_at = snapshot.updated_at; else delete snapshot.landed_at;
    writeFileSync(path, JSON.stringify(snapshot));
  };
  const markLanded = goal => setLanded(goal, true);
  const [first, second] = f.members.map(({ goal }) => goal);
  // The fixture starts after landing; take it back to before landing.
  for (const goal of [first, second]) setLanded(goal, false);
  // A member not yet landed is landed first, and a batch with one unlanded member is not verified.
  for (const goal of [first, second]) {
    assert.equal(landed(goal), false);
    const next = gdd(f.root, ["next", "--goal", goal, "--json"]);
    assert.equal(next.action, "land_goal", JSON.stringify(next));
    assert.equal(next.human_authorization_required, false);
  }
  markLanded(first);
  assert.notEqual(gdd(f.root, ["next", "--goal", first, "--json"]).action, "verify_batch");
  markLanded(second);
  for (const goal of [first, second]) {
    const next = gdd(f.root, ["next", "--goal", goal, "--json"]);
    assert.equal(next.action, "verify_batch", JSON.stringify(next));
    assert.equal(next.human_authorization_required, false);
    assert.equal(next.session.end, false);
    assert.equal(next.run, `./gdd release verify --release ${f.rel} --summary 'Full suite on the merged batch baseline'`);
  }
  commit(f.root);
  failedRun(f, []);
  writeFileSync(join(f.root, "test/failure.test.mjs"), "import test from 'node:test';\n// verifies: none -- Controller routing fixture without a behavior claim\ntest('repaired integration', () => {});\n");
  commit(f.root);
  assert.equal(verify(f).release.status, "complete");
  commit(f.root);
  assert.notEqual(gdd(f.root, ["next", "--goal", first, "--json"]).action, "verify_batch");
});

// verifies: B-19be614b
test("after a failing verify on a batch with a pending person-owned release finding, next stops for a person instead of offering verify_batch again", t => {
  const f = fixture(t, 2, false, null, "batch");
  failedRun(f, []);
  const failed = verify(f);
  assert.equal(failed.ok, true, JSON.stringify(failed));
  assert.equal(failed.release.status, "planned");
  assert.equal(failed.release.findings.at(-1).owner, "person");
  commit(f.root);
  for (const { goal } of f.members) {
    const next = gdd(f.root, ["next", "--goal", goal, "--json"]);
    assert.equal(next.action, "batch_verify_failed", JSON.stringify(next));
    assert.equal(next.human_authorization_required, true);
    assert.equal(next.session.end, true);
    assert.equal(next.run, null);
    assert.equal(next.release_id, f.rel);
  }
  // A person repairs the integration and verifies; the batch completes and next stops offering either.
  writeFileSync(join(f.root, "test/failure.test.mjs"), "import test from 'node:test';\n// verifies: none -- Controller routing fixture without a behavior claim\ntest('repaired integration', () => {});\n");
  commit(f.root);
  assert.equal(verify(f).release.status, "complete");
  commit(f.root);
  const after = gdd(f.root, ["next", "--goal", f.members[0].goal, "--json"]).action;
  assert.ok(!["verify_batch", "batch_verify_failed"].includes(after), after);
});

// verifies: B-19be614b
test("next does not offer verify_batch while a landed batch member fails its completion audit, and stops naming the member instead", t => {
  const f = fixture(t, 2, false, null, "batch");
  const [first, second] = f.members.map(({ goal }) => goal);
  const added = gdd(f.root, ["finding", "add", "--goal", first, "--classification", "defect", "--summary", "Fixture blocker", "--affects", "SC-0001", "--blocking", "--why", "It falsifies the only success criterion"]);
  assert.equal(added.ok, true, JSON.stringify(added));
  commit(f.root);
  // The refusal this selection must not hand over.
  assert.equal(verify(f).code, "release_no_longer_satisfied");
  for (const goal of [first, second]) {
    const next = gdd(f.root, ["next", "--goal", goal, "--json"]);
    assert.equal(next.action, "batch_member_unsatisfied", JSON.stringify(next));
    assert.equal(next.human_authorization_required, true);
    assert.equal(next.session.end, true);
    assert.equal(next.run, null);
    assert.equal(next.release_id, f.rel);
    assert.deepEqual(next.unsatisfied_members.map(member => member.goal_id), [first], JSON.stringify(next));
  }
});

// verifies: B-19be614b
test("next never selects release verify for a release that ships", t => {
  const f = fixture(t, 1);
  const goal = f.members[0].goal;
  const path = join(f.root, `.gdd/goals/${goal}/goal.json`);
  const snapshot = JSON.parse(readFileSync(path, "utf8"));
  snapshot.landed_at = snapshot.updated_at;
  writeFileSync(path, JSON.stringify(snapshot));
  assert.notEqual(gdd(f.root, ["next", "--goal", goal, "--json"]).action, "verify_batch");
});

function unland(f, goal) {
  const path = join(f.root, `.gdd/goals/${goal}/goal.json`);
  const snapshot = JSON.parse(readFileSync(path, "utf8"));
  delete snapshot.landed_at;
  writeFileSync(path, JSON.stringify(snapshot));
}

// verifies: B-0acebc93
test("with the merge grant held, landing needs no person and pushes nothing, while deploying a release still needs one", t => {
  const f = fixture(t, 1);
  const goal = f.members[0].goal;
  unland(f, goal);
  assert.equal(gdd(f.root, ["autonomy", "merge", "enable", "--approved-by", "Fixture Person"]).ok, true);
  const next = gdd(f.root, ["next", "--goal", goal, "--json"]);
  assert.equal(next.action, "land_goal", JSON.stringify(next));
  assert.equal(next.human_authorization_required, false);
  assert.ok(next.git.length > 0, JSON.stringify(next.git));
  for (const command of next.git) assert.doesNotMatch(command, /\bpush\b/, command);
  // Take the member back to landed and the release to ready, so deploying is the next step.
  const goalPath = join(f.root, `.gdd/goals/${goal}/goal.json`);
  const snapshot = JSON.parse(readFileSync(goalPath, "utf8"));
  writeFileSync(goalPath, JSON.stringify({ ...snapshot, landed_at: snapshot.updated_at }));
  commit(f.root);
  assert.equal(verify(f).ok, true);
  assert.equal(gdd(f.root, ["release", "ready", "--release", f.rel]).ok, true);
  const before = readFileSync(join(f.root, `.gdd/releases/${f.rel}.json`), "utf8");
  const deployed = gdd(f.root, ["release", "deploy", "--release", f.rel]);
  assert.equal(deployed.code, "human_authorization_required", JSON.stringify(deployed));
  assert.equal(readFileSync(join(f.root, `.gdd/releases/${f.rel}.json`), "utf8"), before);
});

// verifies: B-0acebc93, B-19be614b
test("without the merge grant a batch member waiting to land stops for a person while another member of the same batch is still offered work", t => {
  const f = fixture(t, 1, false, null, "batch");
  const waiting = f.members[0].goal;
  unland(f, waiting);
  const started = gdd(f.root, ["goal", "start", "--title", "Member in flight", "--outcome", "The fixture works", "--success", "It works", "--legacy-source", "batch fixture", "--approved-by", "Test Approver"]);
  assert.equal(started.ok, true, JSON.stringify(started));
  const inFlight = started.goal_id;
  const added = gdd(f.root, ["release", "add-goal", "--release", f.rel, "--goal", inFlight]);
  assert.equal(added.ok, true, JSON.stringify(added));
  commit(f.root);
  const stopped = gdd(f.root, ["next", "--goal", waiting, "--json"]);
  assert.equal(stopped.action, "land_goal", JSON.stringify(stopped));
  assert.equal(stopped.human_authorization_required, true);
  assert.equal(stopped.merge_grant, null);
  assert.equal(stopped.session.end, true);
  const offered = gdd(f.root, ["next", "--goal", inFlight, "--json"]);
  assert.ok(!["none", "land_goal", "verify_batch"].includes(offered.action), JSON.stringify(offered));
  assert.equal(offered.human_authorization_required, false, JSON.stringify(offered));
  assert.equal(offered.session.end, false, JSON.stringify(offered));
});

// verifies: B-19be614b
test("release add-goal --from-batch moves every member of a complete batch to one planned release once, and refuses an incomplete batch or a partial one writing nothing", t => {
  const f = fixture(t, 2, false, null, "batch");
  const b = gdd(f.root, ["behavior", "capture", "--statement", "Ship rule is broken.", "--applies-to", "src/ship.mjs", "--defect", "fixture defect"]);
  const shipGoal = gdd(f.root, ["goal", "start", "--title", "Ship member", "--outcome", "The fixture ships", "--success", "It ships", "--from-defect", b.behavior_id, "--input-form", "none|This fixture consumes no external input"]).goal_id;
  const target = gdd(f.root, ["release", "create", "--name", "Ship target", "--goal", shipGoal]).release_id;
  const otherBatch = gdd(f.root, ["release", "create", "--name", "Another batch", "--kind", "batch", "--goal", shipGoal]).release_id;
  const records = () => [f.rel, target, otherBatch].map(id => `.gdd/releases/${id}.json`)
    .concat(f.members.flatMap(({ goal }) => [`.gdd/goals/${goal}/goal.json`, `.gdd/goals/${goal}/events.jsonl`]))
    .map(path => readFileSync(join(f.root, path), "utf8"));
  // Not complete yet: refuses and writes nothing.
  let before = records();
  const early = gdd(f.root, ["release", "add-goal", "--release", target, "--from-batch", f.rel]);
  assert.equal(early.code, "batch_not_complete", JSON.stringify(early));
  assert.deepEqual(records(), before);
  failedRun(f, []);
  writeFileSync(join(f.root, "test/failure.test.mjs"), "import test from 'node:test';\n// verifies: none -- Controller routing fixture without a behavior claim\ntest('repaired integration', () => {});\n");
  commit(f.root);
  const passed = verify(f);
  assert.equal(passed.ok, true, JSON.stringify(passed));
  commit(f.root);
  assert.equal(gdd(f.root, ["release", "status", "--release", f.rel]).status, "complete");
  // Naming only some of its members refuses, through --from-batch or a plain --goal.
  before = records();
  const partial = gdd(f.root, ["release", "add-goal", "--release", target, "--from-batch", f.rel, "--goal", f.members[0].goal]);
  assert.equal(partial.code, "batch_members_partial", JSON.stringify(partial));
  const plain = gdd(f.root, ["release", "add-goal", "--release", target, "--goal", f.members[1].goal]);
  assert.equal(plain.code, "batch_members_partial", JSON.stringify(plain));
  assert.match(plain.message, /--from-batch/);
  // Another batch is not a release that ships.
  const toBatch = gdd(f.root, ["release", "add-goal", "--release", otherBatch, "--from-batch", f.rel]);
  assert.equal(toBatch.code, "batch_ships_nothing", JSON.stringify(toBatch));
  assert.deepEqual(records(), before);
  // The whole batch joins in one step.
  const joined = gdd(f.root, ["release", "add-goal", "--release", target, "--from-batch", f.rel]);
  assert.equal(joined.ok, true, JSON.stringify(joined));
  const batch = JSON.parse(readFileSync(join(f.root, `.gdd/releases/${f.rel}.json`), "utf8"));
  assert.equal(batch.status, "joined");
  assert.equal(batch.joined_release, target);
  const destination = JSON.parse(readFileSync(join(f.root, `.gdd/releases/${target}.json`), "utf8"));
  assert.deepEqual(destination.goal_ids, [shipGoal, ...f.members.map(({ goal }) => goal)]);
  for (const { goal } of f.members) {
    assert.equal(JSON.parse(readFileSync(join(f.root, `.gdd/goals/${goal}/goal.json`), "utf8")).integration_branch, destination.branch);
  }
  const status = gdd(f.root, ["release", "status", "--release", f.rel]);
  assert.deepEqual([status.status, status.joined_release], ["joined", target]);
  // Once only.
  const again = gdd(f.root, ["release", "add-goal", "--release", target, "--from-batch", f.rel]);
  assert.equal(again.code, "batch_already_joined", JSON.stringify(again));
});

// verifies: B-8d4fc5be
test("a release write failure rolls back reopened members and filed behavior defects", t => {
  const f = fixture(t, 2);
  const [member, accepted] = f.members;
  for (const m of [member, accepted]) {
    const eventsPath = join(f.root, `.gdd/goals/${m.goal}/events.jsonl`);
    const events = readFileSync(eventsPath, "utf8").trim().split("\n").map(JSON.parse);
    events.findLast(e => e.type === "goal.satisfied").payload.governing_behaviors = [m.behavior];
    writeFileSync(eventsPath, events.map(e => JSON.stringify(e)).join("\n") + "\n");
  }
  const acceptedPath = join(f.root, `.gdd/goals/${accepted.goal}/goal.json`);
  const acceptedSnapshot = JSON.parse(readFileSync(acceptedPath, "utf8"));
  acceptedSnapshot.landed_at = acceptedSnapshot.updated_at;
  writeFileSync(acceptedPath, JSON.stringify(acceptedSnapshot));
  assert.equal(gdd(f.root, ["goal", "accept", "--goal", accepted.goal, "--approved-by", "fixture person"]).ok, true);
  const outside = gdd(f.root, ["behavior", "capture", "--statement", "Another fixture rule holds.", "--applies-to", "outside.mjs"]).behavior_id;
  const id = failedRun(f, [member.behavior, accepted.behavior, outside]);
  const releasePath = join(f.root, `.gdd/releases/${f.rel}.json`);
  const paths = [
    releasePath,
    ...["goal.json", "graph.json", "goal.md", "events.jsonl"].map(name => join(f.root, `.gdd/goals/${member.goal}`, name)),
    join(f.root, `.gdd/behaviors/${accepted.behavior}.json`),
    join(f.root, `.gdd/behaviors/${outside}.json`),
  ];
  const before = paths.map(path => readFileSync(path, "utf8"));
  const failed = gdd(f.root, ["release", "verify", "--release", f.rel, "--summary", "Full run failed"], releasePath,
    [join(f.root, `.gdd/goals/${member.goal}/.write.lock`)]);
  assert.equal(failed.ok, false);
  assert.deepEqual(JSON.parse(readFileSync(join(f.root, "locks-observed.json"), "utf8")), [true]);
  assert.deepEqual(paths.map(path => readFileSync(path, "utf8")), before);
  commit(f.root);
  assert.equal(verify(f).ok, true);
});

// verifies: B-8d4fc5be
test("unannotated runtime failures block the release and create a person-owned finding", t => {
  const f = fixture(t);
  failedRun(f, []);
  const result = verify(f);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(result.reopened, []);
  assert.equal(result.release.composition_evidence.at(-1).verdict, "fail");
  assert.equal(result.release.findings.at(-1).owner, "person");
  assert.equal(gdd(f.root, ["release", "ready", "--release", f.rel]).code, "composition_unverified");
});

// verifies: B-8d4fc5be
test("a path-filtered full run cannot replace a fresh integration execution", t => {
  const f = fixture(t);
  failedRun(f, []);
  assert.equal(verify(f, ["--full-run", runRecord(f)]).code, "invalid_value");
});

// verifies: B-8d4fc5be
test("an unknown annotated behavior remains unrouted without defect filing and cannot hide a failing full run", t => {
  const f = fixture(t);
  const id = failedRun(f, ["B-00000000"]);
  const result = verify(f);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(result.unrouted, ["B-00000000"]);
  assert.deepEqual(result.defects_filed, []);
  assert.deepEqual(result.defects_unfiled, []);
  assert.equal(result.release.findings.at(-1).owner, "person");
  assert.equal(result.release.findings.at(-1).blocking, true);
  assert.equal(result.release.findings.at(-1).status, "pending");
  assert.equal(gdd(f.root, ["release", "ready", "--release", f.rel]).code, "composition_unverified");
});

// verifies: B-8d4fc5be
test("unrouted bound behavior failures stay on person-owned release.findings without touching B-*.json and clear on a passing release verify", t => {
  const f = fixture(t);
  const outside = gdd(f.root, ["behavior", "capture", "--statement", "Unrelated fixture rule remains healthy.", "--applies-to", "unrelated.mjs"]).behavior_id;
  const outsidePath = join(f.root, `.gdd/behaviors/${outside}.json`);
  const outsideBefore = readFileSync(outsidePath, "utf8");
  failedRun(f, [outside]);

  const failed = verify(f);
  assert.equal(failed.ok, true, JSON.stringify(failed));
  assert.deepEqual(failed.reopened, []);
  assert.deepEqual(failed.unrouted, [outside]);
  assert.deepEqual(failed.defects_filed, []);
  assert.deepEqual(failed.defects_unfiled, []);
  assert.equal(JSON.parse(readFileSync(outsidePath, "utf8")).defect, undefined);
  assert.equal(readFileSync(outsidePath, "utf8"), outsideBefore);
  assert.equal(failed.release.findings.length, 1);
  assert.equal(failed.release.findings[0].owner, "person");
  assert.equal(failed.release.findings[0].blocking, true);
  assert.equal(failed.release.findings[0].status, "pending");
  assert.equal(gdd(f.root, ["release", "ready", "--release", f.rel]).code, "composition_unverified");

  // Repair the integration test fixture and run a passing release verify: findings resolve cleanly and outside remains clean.
  writeFileSync(join(f.root, "test/failure.test.mjs"), `import test from 'node:test';\n// verifies: ${outside}\ntest('fixture failure', () => {});\n`);
  commit(f.root);
  const passed = verify(f);
  assert.equal(passed.ok, true, JSON.stringify(passed));
  assert.equal(passed.release.composition_evidence.at(-1).verdict, "pass");
  assert.equal(passed.release.findings.length, 1);
  assert.equal(passed.release.findings[0].status, "resolved");
  assert.equal(passed.release.findings[0].resolved_by_run, passed.release.composition_evidence.at(-1).full_run.id_or_url);
  assert.equal(readFileSync(outsidePath, "utf8"), outsideBefore);
  assert.equal(gdd(f.root, ["release", "ready", "--release", f.rel]).ok, true);
});

// verifies: B-8d4fc5be
test("defects already filed by test all cannot prevent a failing release run reopening a member", t => {
  const f = fixture(t);
  const member = f.members[0];
  const eventsPath = join(f.root, `.gdd/goals/${member.goal}/events.jsonl`);
  const events = readFileSync(eventsPath, "utf8").trim().split("\n").map(JSON.parse);
  events.findLast(e => e.type === "goal.satisfied").payload.governing_behaviors = [member.behavior];
  writeFileSync(eventsPath, events.map(e => JSON.stringify(e)).join("\n") + "\n");
  const id = failedRun(f, [member.behavior], true);
  assert.ok(JSON.parse(readFileSync(join(f.root, `.gdd/behaviors/${member.behavior}.json`), "utf8")).defect);
  const result = verify(f);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(result.reopened.map(item => item.goal_id), [member.goal]);
  assert.equal(gdd(f.root, ["release", "ready", "--release", f.rel]).code, "release_no_longer_satisfied");
});

// verifies: B-9604b53d
test("a full run failed only by unconfigured test files records a finding that names them and the run record", t => {
  const f = fixture(t);
  mkdirSync(join(f.root, "test"), { recursive: true });
  mkdirSync(join(f.root, "deploy"), { recursive: true });
  writeFileSync(join(f.root, "test/a.test.mjs"), "import test from 'node:test';\n// verifies: none -- configured passing fixture\ntest('configured pass', () => {});\n");
  writeFileSync(join(f.root, "deploy/b.test.mjs"), "import test from 'node:test';\n// verifies: none -- unconfigured fixture\ntest('unconfigured', () => {});\n");
  const reporter = new URL("../lib/node-test-reporter.mjs", import.meta.url).href;
  assert.equal(gdd(f.root, ["test", "configure", "--pattern", "test/**", "--command", `node --test --test-reporter='${reporter}' {files}`, "--results", "node", "--approved-by", "tester"]).ok, true);
  f.head = commit(f.root);
  const result = verify(f);
  assert.equal(result.ok, true, JSON.stringify(result));
  const entry = result.release.composition_evidence.at(-1);
  assert.equal(entry.verdict, "fail");
  assert.equal(entry.counts.fail, 0);
  const titles = result.release.findings.map(finding => finding.title);
  assert.ok(!titles.includes("Full test run failed without attributable test results"), JSON.stringify(titles));
  const finding = result.release.findings.find(item => /unconfigured/i.test(item.title));
  assert.ok(finding, JSON.stringify(titles));
  assert.equal(finding.owner, "person");
  assert.ok(finding.title.includes("deploy/b.test.mjs"), finding.title);
  assert.ok(finding.title.includes(`.gdd/test-runs/${entry.full_run.id_or_url}`), finding.title);
  assert.ok(!finding.title.includes("test/a.test.mjs"), finding.title);
});

// verifies: B-a8eeb99f
test("release verify failure restates a reopened member's preservation constraint amended by another member of the same release", t => {
  const f = fixture(t, 2);
  const [a, b] = f.members;
  // Member A preserves a behavior that member B later amended; the catalog holds B's new wording while A's constraint still quotes the old wording.
  const kept = gdd(f.root, ["behavior", "capture", "--statement", "Old sibling rule.", "--applies-to", "src/sibling.mjs"]).behavior_id;
  assert.equal(gdd(f.root, ["goal", "amend", "--goal", a.goal, "--preserves", kept, "--approved-by", "fixture person"]).ok, true);
  assert.equal(gdd(f.root, ["evidence", "record", "--goal", a.goal, "--subject", "CON-0001", "--kind", "test", "--verdict", "pass", "--summary", "Fixture passed"]).ok, true);
  assert.equal(gdd(f.root, ["evidence", "record", "--goal", a.goal, "--subject", a.goal, "--kind", "certification", "--manual", "--approved-by", "Rodney Willis", "--basis", "verified", "--certifier", "fixture person", "--producer", "fixture/reasoning", "--verdict", "pass", "--summary", "Fixture certified"]).ok, true);
  preTargetedCloseFixture(f.root, ["goal", "close", "--goal", a.goal]);
  assert.equal(gdd(f.root, ["goal", "close", "--goal", a.goal]).ok, true);
  preTargetedCloseFixture(f.root, ["next", "--goal", a.goal]);
  const aGoalPath = join(f.root, `.gdd/goals/${a.goal}/goal.json`);
  const behaviorPath = join(f.root, `.gdd/behaviors/${kept}.json`);
  const behavior = JSON.parse(readFileSync(behaviorPath, "utf8"));
  writeFileSync(behaviorPath, JSON.stringify({ ...behavior, statement: "New sibling rule.", amended_by: [b.goal] }, null, 2) + "\n");
  for (const member of [a, b]) {
    const path = join(f.root, `.gdd/goals/${member.goal}/events.jsonl`);
    const events = readFileSync(path, "utf8").trim().split("\n").map(JSON.parse);
    events.findLast(e => e.type === "goal.satisfied").payload.governing_behaviors = [member.behavior];
    writeFileSync(path, events.map(e => JSON.stringify(e)).join("\n") + "\n");
  }
  failedRun(f, [a.behavior]);
  const result = verify(f);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(gdd(f.root, ["status", "--goal", a.goal]).status, "blocked");
  const updatedA = JSON.parse(readFileSync(aGoalPath, "utf8"));
  assert.equal(updatedA.constraints.find(c => c.id === "CON-0001").statement, "New sibling rule.");
  assert.ok(result.restated.some(item => item.goal_id === a.goal && item.constraint_id === "CON-0001" && item.amended_by === b.goal), JSON.stringify(result.restated));
  const eventsA = readFileSync(join(f.root, `.gdd/goals/${a.goal}/events.jsonl`), "utf8").trim().split("\n").map(JSON.parse);
  assert.ok(eventsA.some(event => event.type === "constraint.restated" && event.payload.restated.some(r => r.constraint_id === "CON-0001" && r.amended_by === b.goal)));
});

// verifies: B-a8eeb99f
test("work done on an in-flight release member restates a preservation constraint amended by another member of the same release, and leaves outside amendments untouched", t => {
  const f = fixture(t, 2);
  const [a, b] = f.members;
  const inRel = gdd(f.root, ["behavior", "capture", "--statement", "Old in-release rule.", "--applies-to", "src/in-rel.mjs"]).behavior_id;
  const outRel = gdd(f.root, ["behavior", "capture", "--statement", "Old outside rule.", "--applies-to", "src/out-rel.mjs"]).behavior_id;
  // Reopen A to active with one work item and two stale preservation constraints: one amended by sibling B, one amended outside the release.
  const aGoalPath = join(f.root, `.gdd/goals/${a.goal}/goal.json`);
  const aGraphPath = join(f.root, `.gdd/goals/${a.goal}/graph.json`);
  const aGoal = JSON.parse(readFileSync(aGoalPath, "utf8"));
  const aGraph = JSON.parse(readFileSync(aGraphPath, "utf8"));
  aGoal.status = "active";
  aGoal.constraints.push(
    { id: "CON-0098", behavior_id: inRel, statement: "Old in-release rule." },
    { id: "CON-0099", behavior_id: outRel, statement: "Old outside rule." },
  );
  aGraph.nodes.push(
    { id: "CON-0098", type: "constraint", status: "pending", title: "Old in-release rule.", attributes: { behavior_id: inRel, statement: "Old in-release rule." }, created_at: aGoal.created_at, updated_at: aGoal.updated_at },
    { id: "CON-0099", type: "constraint", status: "pending", title: "Old outside rule.", attributes: { behavior_id: outRel, statement: "Old outside rule." }, created_at: aGoal.created_at, updated_at: aGoal.updated_at },
  );
  writeFileSync(aGoalPath, JSON.stringify(aGoal, null, 2) + "\n");
  writeFileSync(aGraphPath, JSON.stringify(aGraph, null, 2) + "\n");
  for (const [id, statement, amendedBy] of [
    [inRel, "New in-release rule.", [b.goal]],
    [outRel, "New outside rule.", ["GOAL-2026-08-outside-goal"]],
  ]) {
    const p = join(f.root, `.gdd/behaviors/${id}.json`);
    const rec = JSON.parse(readFileSync(p, "utf8"));
    writeFileSync(p, JSON.stringify({ ...rec, statement, amended_by: amendedBy }, null, 2) + "\n");
  }
  const work = gdd(f.root, ["work", "add", "--goal", a.goal, "--title", "Reopened repair"]).event.payload.node_id;
  assert.equal(gdd(f.root, ["work", "start", "--goal", a.goal, "--node", work]).ok, true);
  const done = gdd(f.root, ["work", "done", "--goal", a.goal, "--node", work, "--out-of-scope", "fixture repair completing without code edits to trigger release restatement"]);
  assert.equal(done.ok, true, JSON.stringify(done));
  const updatedA = JSON.parse(readFileSync(aGoalPath, "utf8"));
  assert.equal(updatedA.constraints.find(c => c.id === "CON-0098").statement, "New in-release rule.");
  assert.equal(updatedA.constraints.find(c => c.id === "CON-0099").statement, "Old outside rule.");
  assert.equal(done.restated.length, 1);
  assert.equal(done.restated[0].constraint_id, "CON-0098");
  assert.equal(done.restated[0].amended_by, b.goal);
});

/**
 * Register the release fixture's suite as a native Vitest whole-suite command, with one
 * test that fails once and passes on a re-run: a flake, which is what a narrowed re-run
 * is for. The sentinel sits outside the workspace so it is not an input that changed.
 */
function nativeSuite(f, { repair = false } = {}) {
  mkdirSync(join(f.root, "test"), { recursive: true });
  const sentinel = join(tmpdir(), `gdd-narrowed-${Math.random().toString(36).slice(2)}`);
  const script = `node ${process.env.GDD_VITEST_CLI} run --globals --maxWorkers=1`;
  writeFileSync(join(f.root, "package.json"), JSON.stringify({ type: "module", scripts: { test: script } }));
  // Vitest writes caches and timestamp files beside the project; ignored files leave HEAD clean.
  writeFileSync(join(f.root, ".gitignore"), "node_modules/\n.vite/\n.vitest/\n*.timestamp-*\nvitest.config.*.timestamp-*\n");
  // A repair fixture's failure is fixed by editing its file, so it needs no
  // sentinel -- and it loads no built-in, because a test file that imports one
  // can never be proved isolated and so can never be selected by a change.
  writeFileSync(join(f.root, "test/composition.test.mjs"), repair
    ? "// verifies: none -- narrowed composition fixture\n"
      + "test('alpha', () => {});\n"
      + "test('beta', () => {});\n"
      + "test('gamma', () => { throw new Error('broken'); });\n"
    : "// verifies: none -- narrowed composition fixture\n"
      + "import { existsSync, writeFileSync } from 'node:fs';\n"
      + "test('alpha', () => {});\n"
      + "test('beta', () => {});\n"
      + `test('gamma', () => { const s = ${JSON.stringify(sentinel)}; if (existsSync(s)) return; writeFileSync(s, 'seen'); throw new Error('flake'); });\n`);
  // A second file the narrowed run must not re-run, so what it carries forward
  // is something other than nothing.
  if (repair) writeFileSync(join(f.root, "test/other.test.mjs"),
    "// verifies: none -- narrowed composition fixture\ntest('delta', () => {});\n");
  assert.equal(gdd(f.root, ["test", "configure", "--pattern", "test/**", "--coarse-command", "npm test", "--results", "exit", "--approved-by", "tester"]).ok, true);
  f.head = commit(f.root);
}

/** Move HEAD past a recorded composition run without changing what the suite does. */
function moveHead(f, name) {
  writeFileSync(join(f.root, name), "fixture commit");
  f.head = commit(f.root);
}

// verifies: B-7cd683c7
test("a narrowed release verify re-runs only the failed tests and carries the rest forward", { skip: !process.env.GDD_VITEST_CLI }, t => {
  const f = fixture(t);
  nativeSuite(f);
  const failed = verify(f);
  assert.equal(failed.ok, true, JSON.stringify(failed));
  const parent = failed.release.composition_evidence.at(-1);
  assert.equal(parent.verdict, "fail", JSON.stringify(parent));
  assert.equal(parent.counts.pass, 2, JSON.stringify(parent.counts));
  assert.equal(parent.counts.fail, 1, JSON.stringify(parent.counts));
  assert.equal(gdd(f.root, ["release", "ready", "--release", f.rel]).code, "composition_unverified");
  // The failed run left its own records uncommitted; a release verify needs a clean HEAD.
  commit(f.root);
  const result = verify(f, ["--rerun-failed"]);
  assert.equal(result.ok, true, JSON.stringify(result));
  const entry = result.release.composition_evidence.at(-1);
  assert.equal(entry.verdict, "pass", JSON.stringify(entry));
  assert.equal(entry.counts.pass, 3, JSON.stringify(entry.counts));
  assert.equal(entry.counts.fail, 0, JSON.stringify(entry.counts));
  assert.equal(entry.narrowed.parent_run, parent.full_run.id_or_url);
  assert.deepEqual(entry.narrowed.reran, ["gamma"]);
  assert.deepEqual(entry.narrowed.carried_forward, { pass: 2, fail: 0, skip: 0, todo: 0 });
  assert.equal(gdd(f.root, ["release", "ready", "--release", f.rel]).ok, true);
});

// verifies: B-7cd683c7
test("a narrowed release verify re-runs a changed test file whole and carries the untouched files forward", { skip: !process.env.GDD_VITEST_CLI }, t => {
  const f = fixture(t);
  nativeSuite(f, { repair: true });
  const failed = verify(f);
  assert.equal(failed.ok, true, JSON.stringify(failed));
  const parent = failed.release.composition_evidence.at(-1);
  assert.equal(parent.verdict, "fail", JSON.stringify(parent));
  assert.equal(parent.counts.pass, 3, JSON.stringify(parent.counts));
  assert.equal(parent.counts.fail, 1, JSON.stringify(parent.counts));
  // The failed run left its own records uncommitted; a release verify needs a clean HEAD.
  commit(f.root);
  // The repair for a failing test lands in the file that holds it. That file's
  // other tests are an input that changed, so the narrowed run owes the whole
  // file rather than the one name that failed, and owes nothing from the file
  // it did not touch.
  writeFileSync(join(f.root, "test/composition.test.mjs"),
    "// verifies: none -- narrowed composition fixture\n"
    + "test('alpha', () => {});\n"
    + "test('beta', () => {});\n"
    + "test('gamma', () => {});\n"
    + "test('epsilon', () => {});\n");
  f.head = commit(f.root);
  const result = verify(f, ["--rerun-failed"]);
  assert.equal(result.ok, true, JSON.stringify(result));
  const entry = result.release.composition_evidence.at(-1);
  assert.equal(entry.verdict, "pass", JSON.stringify(entry));
  assert.equal(entry.counts.pass, 5, JSON.stringify(entry.counts));
  assert.equal(entry.counts.fail, 0, JSON.stringify(entry.counts));
  assert.equal(entry.narrowed.parent_run, parent.full_run.id_or_url);
  assert.deepEqual(entry.narrowed.reran, ["alpha", "beta", "epsilon", "gamma"]);
  assert.deepEqual(entry.narrowed.carried_forward, { pass: 1, fail: 0, skip: 0, todo: 0 });
  assert.equal(gdd(f.root, ["release", "ready", "--release", f.rel]).ok, true);
});

// verifies: B-7cd683c7
test("--rerun-failed narrows only a controller-produced failure, never a missing or passing one", t => {
  const f = fixture(t);
  assert.equal(verify(f, ["--rerun-failed"]).code, "composition_not_failed");
  failedRun(f, []);
  assert.equal(verify(f).release.composition_evidence.at(-1).verdict, "fail");
  writeFileSync(join(f.root, "test/failure.test.mjs"), "import test from 'node:test';\n// verifies: none -- repaired routing fixture\ntest('repaired', () => {});\n");
  f.head = commit(f.root);
  assert.equal(verify(f).release.composition_evidence.at(-1).verdict, "pass");
  moveHead(f, "after-pass.txt");
  const refused = verify(f, ["--rerun-failed"]);
  assert.equal(refused.code, "composition_not_failed", JSON.stringify(refused));
  assert.equal(refused.details.verdict, "pass");
});

// verifies: B-7cd683c7
test("--rerun-failed refuses a parent composition run it cannot read back as recorded", t => {
  const f = fixture(t);
  failedRun(f, []);
  const runId = verify(f).release.composition_evidence.at(-1).full_run.id_or_url;
  moveHead(f, "after-failure.txt");
  const runPath = join(f.root, ".gdd/test-runs", `${runId}.json`);
  const original = readFileSync(runPath, "utf8");
  const record = storedRecord(runPath);
  writeFileSync(runPath, JSON.stringify({ ...record, commit: "0".repeat(40) }));
  assert.equal(verify(f, ["--rerun-failed"]).code, "full_run_unreadable");
  const drifted = storedRecord(runPath);
  drifted.commit = record.commit;
  drifted.groups[0].invocations[0].instances.push({ ...drifted.groups[0].invocations[0].instances[0], outcome: "pass" });
  writeFileSync(runPath, JSON.stringify(drifted));
  assert.equal(verify(f, ["--rerun-failed"]).code, "full_run_unreadable");
  writeFileSync(runPath, original);
  rmSync(runPath);
  rmSync(join(f.root, ".git/gdd/test-runs", `${runId}.json`), { force: true });
  assert.equal(verify(f, ["--rerun-failed"]).code, "full_run_unreadable");
});

// verifies: B-7cd683c7
test("--rerun-failed refuses a parent whose runner cannot be retried exactly", t => {
  const f = fixture(t);
  failedRun(f, []);
  assert.equal(verify(f).release.composition_evidence.at(-1).verdict, "fail");
  moveHead(f, "after-node-failure.txt");
  const refused = verify(f, ["--rerun-failed"]);
  assert.equal(refused.code, "test_rerun_stale", JSON.stringify(refused));
});

// verifies: B-7cd683c7
test("--rerun-failed refuses a parent recorded before input snapshots existed", { skip: !process.env.GDD_VITEST_CLI }, t => {
  const f = fixture(t);
  // A composition run the controller recorded before narrowing existed carries
  // no input snapshot and no native observation: its group only reports an exit
  // code. An unrecognized exit-only command records exactly that shape.
  mkdirSync(join(f.root, "test"), { recursive: true });
  writeFileSync(join(f.root, "test/composition.test.mjs"), "// verifies: none -- pre-upgrade composition fixture\n");
  assert.equal(gdd(f.root, ["test", "configure", "--pattern", "test/**", "--coarse-command", "node -e \"process.exit(1)\"", "--results", "exit", "--approved-by", "tester"]).ok, true);
  f.head = commit(f.root);
  const failed = verify(f);
  assert.equal(failed.ok, true, JSON.stringify(failed));
  const parent = failed.release.composition_evidence.at(-1);
  assert.equal(parent.verdict, "fail", JSON.stringify(parent));
  commit(f.root);
  const runPath = join(f.root, ".gdd/test-runs", `${parent.full_run.id_or_url}.json`);
  const record = storedRecord(runPath);
  assert.deepEqual(record.groups.map(group => group.results), ["exit"], JSON.stringify(record.groups));
  delete record.inputs;
  writeFileSync(runPath, JSON.stringify(record));
  // The upgraded controller now recognizes the suite as a native Vitest plan, so
  // the retry reaches parent selection instead of refusing the plan itself.
  nativeSuite(f);
  const refused = verify(f, ["--rerun-failed"]);
  assert.equal(refused.code, "test_rerun_stale", JSON.stringify(refused));
  assert.equal(refused.details.reason, "no_input_snapshot", JSON.stringify(refused.details));
  assert.equal(refused.details.run_id, parent.full_run.id_or_url, JSON.stringify(refused.details));
  assert.equal(refused.details.log, `.gdd/test-runs/${parent.full_run.id_or_url}.log`, JSON.stringify(refused.details));
  // A refusal writes nothing: the failed parent is still the newest entry.
  const release = JSON.parse(readFileSync(join(f.root, ".gdd/releases", `${f.rel}.json`), "utf8"));
  assert.equal(release.composition_evidence.length, 1, JSON.stringify(release.composition_evidence));
  assert.equal(release.composition_evidence.at(-1).full_run.id_or_url, parent.full_run.id_or_url);
});

// verifies: B-a8eeb99f
test("work done restates landed-main preservation constraints outside any release and deduplicates across multiple open releases", t => {
  const f = fixture(t, 2);
  const [a, b] = f.members;
  // Create a second open release containing A so A belongs to two open releases simultaneously.
  const rel2 = gdd(f.root, ["release", "create", "--name", "Second open release", "--goal", a.goal, "--goal", b.goal]).release_id;
  assert.ok(rel2);

  // Landed-main amender goal (member b is satisfied and its goal.satisfied head_commit is in HEAD ancestry).
  const landedBeh = gdd(f.root, ["behavior", "capture", "--statement", "Old landed rule.", "--applies-to", "src/landed-wd.mjs"]).behavior_id;
  const relMemberBeh = gdd(f.root, ["behavior", "capture", "--statement", "Old multi-rel rule.", "--applies-to", "src/multirel-wd.mjs"]).behavior_id;

  // Standalone goal outside any release preserving landedBeh
  const standaloneDef = gdd(f.root, ["behavior", "capture", "--statement", "Standalone defect.", "--applies-to", "src/standalone.mjs", "--defect", "standalone defect"]).behavior_id;
  const standalone = gdd(f.root, ["goal", "start", "--title", "Standalone work done", "--outcome", "Standalone works", "--success", "Done", "--from-defect", standaloneDef, "--preserves", landedBeh, "--input-form", "none|This fixture consumes no external input"]).goal_id;
  const sWork = gdd(f.root, ["work", "add", "--goal", standalone, "--title", "Standalone work"]).event.payload.node_id;
  assert.equal(gdd(f.root, ["work", "start", "--goal", standalone, "--node", sWork]).ok, true);

  // Amend landedBeh by b (which is satisfied and has goal.satisfied head_commit in HEAD ancestry)
  const landedBehPath = join(f.root, `.gdd/behaviors/${landedBeh}.json`);
  const landedBehRec = JSON.parse(readFileSync(landedBehPath, "utf8"));
  writeFileSync(landedBehPath, JSON.stringify({ ...landedBehRec, statement: "New landed rule.", amended_by: [b.goal] }, null, 2) + "\n");
  const bEventsPath = join(f.root, `.gdd/goals/${b.goal}/events.jsonl`);
  const bEvents = readFileSync(bEventsPath, "utf8").trim().split("\n").map(JSON.parse);
  bEvents.findLast(e => e.type === "goal.satisfied").payload.head_commit = f.head;
  writeFileSync(bEventsPath, bEvents.map(e => JSON.stringify(e)).join("\n") + "\n");

  const sDone = gdd(f.root, ["work", "done", "--goal", standalone, "--node", sWork, "--out-of-scope", "fixture work done outside any release triggering landed-main restatement"]);
  assert.equal(sDone.ok, true, JSON.stringify(sDone));
  assert.equal(sDone.restated.length, 1, JSON.stringify(sDone));
  assert.equal(sDone.restated[0].behavior_id, landedBeh);
  assert.equal(sDone.restated[0].amended_by, b.goal);
  assert.equal(sDone.restated[0].provenance, "landed_main");
  const standaloneGoal = JSON.parse(readFileSync(join(f.root, `.gdd/goals/${standalone}/goal.json`), "utf8"));
  assert.equal(standaloneGoal.constraints.find(c => c.behavior_id === landedBeh).statement, "New landed rule.");
  const sEvents = readFileSync(join(f.root, `.gdd/goals/${standalone}/events.jsonl`), "utf8").trim().split("\n").map(JSON.parse);
  const sRestated = sEvents.filter(e => e.type === "constraint.restated");
  assert.equal(sRestated.length, 1);
  assert.equal(sRestated[0].payload.release_id, null);

  // Reopen A (in two open releases f.rel and rel2) with stale relMemberBeh amended by co-member b
  const aGoalPath = join(f.root, `.gdd/goals/${a.goal}/goal.json`);
  const aGraphPath = join(f.root, `.gdd/goals/${a.goal}/graph.json`);
  const aGoal = JSON.parse(readFileSync(aGoalPath, "utf8"));
  const aGraph = JSON.parse(readFileSync(aGraphPath, "utf8"));
  aGoal.status = "active";
  aGoal.constraints.push({ id: "CON-0098", behavior_id: relMemberBeh, statement: "Old multi-rel rule." });
  aGraph.nodes.push({ id: "CON-0098", type: "constraint", status: "pending", title: "Old multi-rel rule.", attributes: { behavior_id: relMemberBeh, statement: "Old multi-rel rule." }, created_at: aGoal.created_at, updated_at: aGoal.updated_at });
  writeFileSync(aGoalPath, JSON.stringify(aGoal, null, 2) + "\n");
  writeFileSync(aGraphPath, JSON.stringify(aGraph, null, 2) + "\n");
  const relBehPath = join(f.root, `.gdd/behaviors/${relMemberBeh}.json`);
  const relBehRec = JSON.parse(readFileSync(relBehPath, "utf8"));
  writeFileSync(relBehPath, JSON.stringify({ ...relBehRec, statement: "New multi-rel rule.", amended_by: [b.goal] }, null, 2) + "\n");

  const aWork = gdd(f.root, ["work", "add", "--goal", a.goal, "--title", "Multi release repair"]).event.payload.node_id;
  assert.equal(gdd(f.root, ["work", "start", "--goal", a.goal, "--node", aWork]).ok, true);
  const aDone = gdd(f.root, ["work", "done", "--goal", a.goal, "--node", aWork, "--out-of-scope", "fixture repair testing deduplicated restatement across two open releases"]);
  assert.equal(aDone.ok, true, JSON.stringify(aDone));
  assert.equal(aDone.restated.length, 1, JSON.stringify(aDone.restated));
  const aEvents = readFileSync(join(f.root, `.gdd/goals/${a.goal}/events.jsonl`), "utf8").trim().split("\n").map(JSON.parse);
  assert.equal(aEvents.filter(e => e.type === "constraint.restated").length, 1);

  // Negative (FIND-0001): work done must NOT restate when an earlier landed_main or release_member in amended_by is followed by an unlanded or unattributed last_amended
  const staleLatestBeh = gdd(f.root, ["behavior", "capture", "--statement", "Original stale latest rule.", "--applies-to", "src/stale-latest-wd.mjs"]).behavior_id;
  const staleTarget = gdd(f.root, ["goal", "start", "--title", "Stale Latest Work Done", "--outcome", "Stays untouched", "--success", "Done", "--from-defect", standaloneDef, "--preserves", staleLatestBeh, "--input-form", "none|This fixture consumes no external input"]).goal_id;
  const stWork = gdd(f.root, ["work", "add", "--goal", staleTarget, "--title", "Stale check work"]).event.payload.node_id;
  assert.equal(gdd(f.root, ["work", "start", "--goal", staleTarget, "--node", stWork]).ok, true);
  const staleBehPath = join(f.root, `.gdd/behaviors/${staleLatestBeh}.json`);
  const staleBehRec = JSON.parse(readFileSync(staleBehPath, "utf8"));
  writeFileSync(staleBehPath, JSON.stringify({ ...staleBehRec, statement: "Unlanded latest rule.", amended_by: [b.goal, standalone], last_amended: { at: "2026-11-29T12:00:00Z", goal_id: standalone } }, null, 2) + "\n");
  const stDone = gdd(f.root, ["work", "done", "--goal", staleTarget, "--node", stWork, "--out-of-scope", "fixture checking work done refuses stale unlanded latest amender"]);
  assert.equal(stDone.ok, true, JSON.stringify(stDone));
  assert.equal((stDone.restated || []).length, 0, JSON.stringify(stDone.restated));
  assert.equal(JSON.parse(readFileSync(join(f.root, `.gdd/goals/${staleTarget}/goal.json`), "utf8")).constraints.find(c => c.behavior_id === staleLatestBeh).statement, "Original stale latest rule.");

  const stWork2 = gdd(f.root, ["work", "add", "--goal", staleTarget, "--title", "Unattributed check work"]).event.payload.node_id;
  assert.equal(gdd(f.root, ["work", "start", "--goal", staleTarget, "--node", stWork2]).ok, true);
  writeFileSync(staleBehPath, JSON.stringify({ ...staleBehRec, statement: "Unattributed latest rule.", amended_by: [b.goal], last_amended: { at: "2026-11-29T12:01:00Z" } }, null, 2) + "\n");
  const stDone2 = gdd(f.root, ["work", "done", "--goal", staleTarget, "--node", stWork2, "--out-of-scope", "fixture checking work done refuses unattributed latest amender"]);
  assert.equal(stDone2.ok, true, JSON.stringify(stDone2));
  assert.equal((stDone2.restated || []).length, 0, JSON.stringify(stDone2.restated));
  assert.equal(JSON.parse(readFileSync(join(f.root, `.gdd/goals/${staleTarget}/goal.json`), "utf8")).constraints.find(c => c.behavior_id === staleLatestBeh).statement, "Original stale latest rule.");
  const stEvents = readFileSync(join(f.root, `.gdd/goals/${staleTarget}/events.jsonl`), "utf8").trim().split("\n").map(JSON.parse);
  assert.equal(stEvents.filter(e => e.type === "constraint.restated").length, 0);
});
