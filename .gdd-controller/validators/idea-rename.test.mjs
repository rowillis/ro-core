// Process designer: Rodney Willis
// An idea's title and identifier can change: `idea refine --title`, `idea
// rename`, the `former_ids` redirect every `--idea` passes through, and the
// ref-storage pieces a rename needs (the atomic `renameEntityRef`, a pruning `listRefs`).
import { fixtureDir } from "./fixture-temp.mjs";
import { createFakeGit } from "./fakegit-fixture.mjs";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { listRefs, readEntityFiles, renameEntityRef, writeEntityFiles } from "../lib/refstore.mjs";
import { fileURLToPath } from "node:url";

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));
const NOW = "2026-08-11T09:00:00Z";
const LATER = "2026-09-20T09:00:00Z";

function gdd(workspace, args, { now = NOW, env = process.env } = {}) {
  const argv = ["--workspace", workspace, "--actor", "tester", ...args, "--now", now];
  const result = spawnSync(process.execPath, [controller, ...argv], { encoding: "utf8", env });
  assert.ok(result.stdout, `no output from: ${args.join(" ")}\n${result.stderr}`);
  return { ...JSON.parse(result.stdout), status: result.status };
}

function fsWorkspace() {
  const root = fixtureDir("gdd-rename-");
  gdd(root, ["init"]);
  return root;
}

/** A bare remote and two clones of it, both on ref storage. */
function refClones() {
  const root = fixtureDir("gdd-rename-ref-");
  const remote = join(root, "remote.git");
  execFileSync("git", ["init", "--quiet", "--bare", remote], { stdio: "pipe" });
  const a = join(root, "a");
  const b = join(root, "b");
  for (const clone of [a, b]) {
    execFileSync("git", ["clone", "--quiet", remote, clone], { stdio: "pipe" });
    mkdirSync(join(clone, ".gdd"), { recursive: true });
    writeFileSync(join(clone, ".gdd/storage.json"), JSON.stringify({ mode: "ref", remote: "origin" }));
    gdd(clone, ["init"]);
  }
  return { root, remote, a, b };
}

function lsRemote(workspace, ref) {
  return execFileSync("git", ["ls-remote", "origin", ref], { cwd: workspace, encoding: "utf8" }).trim();
}

function localRef(workspace, ref) {
  const result = spawnSync("git", ["rev-parse", "--verify", "--quiet", ref], { cwd: workspace, encoding: "utf8" });
  return result.status === 0 ? result.stdout.trim() : null;
}

function capture(workspace, title, need = "a need long enough to validate here") {
  const captured = gdd(workspace, ["idea", "capture", "--title", title, "--need", need]);
  assert.equal(captured.ok, true, JSON.stringify(captured));
  return captured.idea_id;
}

function fsFiles(workspace, ideaId) {
  const dir = join(workspace, ".gdd/ideas", ideaId);
  return Object.fromEntries(readdirSync(dir).sort().map((name) => [name, readFileSync(join(dir, name), "utf8")]));
}

/** A `git` look-alike ahead of the real one on PATH, for a spawned controller. */
function fakeGitEnv(script) {
  return createFakeGit(script, { prefix: "gdd-fakegit-" });
}

// verifies: B-2d40dec6
test("idea refine --title changes the title without bumping the revision or staling a specification", () => {
  const root = fsWorkspace();
  const ideaId = capture(root, "Old framing");
  const before = JSON.parse(readFileSync(join(root, ".gdd/ideas", ideaId, "idea.json"), "utf8"));
  const refined = gdd(root, ["idea", "refine", "--idea", ideaId, "--title", "  New framing  "]);
  assert.equal(refined.ok, true, JSON.stringify(refined));
  assert.equal(refined.event.payload.title, "New framing");
  const after = JSON.parse(readFileSync(join(root, ".gdd/ideas", ideaId, "idea.json"), "utf8"));
  assert.equal(after.title, "New framing");
  assert.equal(after.id, ideaId);
  assert.equal(after.revision, before.revision);
  assert.deepEqual(after.specifications, before.specifications);
  const listed = gdd(root, ["ideas", "--idea", ideaId]);
  assert.equal(listed.ideas[0].idea_id, ideaId);
  assert.equal(listed.ideas[0].title, "New framing");

  // the same title is not a change; one character is too short; a bare flag has no value
  assert.equal(gdd(root, ["idea", "refine", "--idea", ideaId, "--title", "New framing"]).code, "no_change");
  assert.equal(gdd(root, ["idea", "refine", "--idea", ideaId, "--title", " x "]).code, "invalid_value");
  assert.equal(gdd(root, ["idea", "refine", "--idea", ideaId, "--title"]).code, "missing_argument");

  // a title alongside a material flag still bumps once, for the material flag
  const both = gdd(root, ["idea", "refine", "--idea", ideaId, "--title", "Third framing", "--risk", "a new risk"]);
  assert.equal(both.event.payload.revision, before.revision + 1);
});

// verifies: B-cb76ae55, B-cd6450e7, B-f80ac8e0, B-98945e1a
test("idea rename in filesystem mode moves the directory, keeps the month, appends idea.renamed, and the old id redirects", () => {
  const root = fsWorkspace();
  const oldId = capture(root, "Original name");
  gdd(root, ["idea", "refine", "--idea", oldId, "--question", "is this still the name?"]);
  const beforeEvents = readFileSync(join(root, ".gdd/ideas", oldId, "events.jsonl"), "utf8");

  const renamed = gdd(root, ["idea", "rename", "--idea", oldId, "--slug", "Better Words"], { now: LATER });
  assert.equal(renamed.ok, true, JSON.stringify(renamed));
  const newId = "IDEA-2026-08-better-words";
  assert.equal(renamed.idea_id, newId);
  assert.equal(renamed.former_id, oldId);
  assert.equal(existsSync(join(root, ".gdd/ideas", oldId)), false);
  const record = JSON.parse(readFileSync(join(root, ".gdd/ideas", newId, "idea.json"), "utf8"));
  assert.equal(record.id, newId);
  assert.deepEqual(record.former_ids, [oldId]);
  const events = readFileSync(join(root, ".gdd/ideas", newId, "events.jsonl"), "utf8");
  assert.ok(events.startsWith(beforeEvents), "prior events must be unchanged");
  const last = JSON.parse(events.trim().split("\n").at(-1));
  assert.equal(last.type, "idea.renamed");
  assert.equal(last.idea_id, newId);
  assert.deepEqual(last.payload, { from: oldId, to: newId });

  // an identical rerun replays rather than refusing
  const again = gdd(root, ["idea", "rename", "--idea", oldId, "--slug", "Better Words"], { now: LATER });
  assert.equal(again.ok, true, JSON.stringify(again));
  assert.equal(again.replayed, true);

  // every --idea naming the old id acts on the new one
  assert.equal(gdd(root, ["ideas", "--idea", oldId]).ideas[0].idea_id, newId);
  const refined = gdd(root, ["idea", "refine", "--idea", oldId, "--risk", "a risk"]);
  assert.equal(refined.idea_id, newId);
  const evaluated = gdd(root, ["idea", "evaluate", "--idea", oldId, "--focus", "value", "--recommendation", "continue", "--summary", "worth it", "--dimension", "value|supported|because"]);
  assert.equal(evaluated.ok, true, JSON.stringify(evaluated));
  assert.equal(evaluated.idea_id, newId);
  // "name" matches the old id only and "idea-2026-08" matches both ids of one idea: neither is ambiguous
  assert.equal(gdd(root, ["ideas", "--idea", "original"]).ideas[0].idea_id, newId);
  assert.equal(gdd(root, ["ideas", "--idea", "IDEA-2026-08"]).ideas[0].idea_id, newId);
  assert.deepEqual(gdd(root, ["ideas"]).ideas.map((idea) => idea.id), [newId]);
  assert.equal(gdd(root, ["audit", "--all"]).ok, true);

  // capture refuses a minted id that is a former id
  const dup = gdd(root, ["idea", "capture", "--title", "Original name", "--need", "a need long enough to validate here"]);
  assert.equal(dup.code, "duplicate_idea");
});

// verifies: B-cb76ae55
test("idea rename refuses idea_not_open, idea_peeled, invalid_value, no_change and duplicate_idea, writing nothing", () => {
  const root = fsWorkspace();
  const one = capture(root, "First idea");
  const two = capture(root, "Second idea");
  const snapshot = () => ({ one: fsFiles(root, one), two: fsFiles(root, two) });
  const before = snapshot();

  for (const [slug, code] of [["---", "invalid_value"], ["First idea", "no_change"], ["Second idea", "duplicate_idea"]]) {
    // Inline, because a separate `---` token reads as a flag named `-`.
    const refused = gdd(root, ["idea", "rename", "--idea", one, `--slug=${slug}`]);
    assert.equal(refused.code, code, `${slug}: ${JSON.stringify(refused)}`);
    assert.notEqual(refused.status, 0);
  }
  assert.equal(gdd(root, ["idea", "rename", "--idea", one, "--slug"]).code, "invalid_value");
  const dup = gdd(root, ["idea", "rename", "--idea", one, "--slug", "Second idea"]);
  assert.equal(dup.details.idea_id, two);
  assert.equal(dup.details.held_by, two);
  assert.deepEqual(snapshot(), before);

  // a former id is held too
  assert.equal(gdd(root, ["idea", "rename", "--idea", two, "--slug", "Renamed second"]).ok, true);
  const held = gdd(root, ["idea", "rename", "--idea", one, "--slug", "Second idea"]);
  assert.equal(held.code, "duplicate_idea");
  assert.equal(held.details.held_by, "IDEA-2026-08-renamed-second");

  // peeled
  const planned = gdd(root, ["idea", "to-plan", "--idea", one]);
  assert.equal(planned.ok, true, JSON.stringify(planned));
  const peeledBefore = fsFiles(root, one);
  const peeled = gdd(root, ["idea", "rename", "--idea", one, "--slug", "Anything else"]);
  assert.equal(peeled.code, "idea_peeled");
  assert.equal(peeled.details.plan_ids.length, 1);
  assert.deepEqual(peeled.details.goal_ids, []);
  assert.deepEqual(fsFiles(root, one), peeledBefore);
  // the title stays amendable after peeling
  assert.equal(gdd(root, ["idea", "refine", "--idea", one, "--title", "First idea, retitled"]).ok, true);

  // parked and discarded
  const parked = capture(root, "Parked idea");
  gdd(root, ["idea", "park", "--idea", parked, "--reason", "later"]);
  assert.equal(gdd(root, ["idea", "rename", "--idea", parked, "--slug", "Elsewhere"]).code, "idea_not_open");
  const discarded = capture(root, "Discarded idea");
  gdd(root, ["idea", "discard", "--idea", discarded, "--reason", "no"]);
  assert.equal(gdd(root, ["idea", "rename", "--idea", discarded, "--slug", "Elsewhere"]).code, "idea_not_open");
});

// verifies: B-f80ac8e0
test("a fragment spelling an inherited object property resolves by substring, never through the alias map's prototype", () => {
  const root = fsWorkspace();
  const oldId = capture(root, "constructor toString valueOf");
  const renamed = gdd(root, ["idea", "rename", "--idea", "constructor", "--slug", "isPrototypeOf toLocaleString"]);
  assert.equal(renamed.ok, true, JSON.stringify(renamed));
  const newId = renamed.idea_id;
  assert.equal(newId, "IDEA-2026-08-isprototypeof-tolocalestring");
  for (const fragment of ["constructor", "toString", "valueOf", "isPrototypeOf", "toLocaleString", "hasOwnProperty", "__proto__"]) {
    const listed = gdd(root, ["ideas", "--idea", fragment]);
    if (fragment === "hasOwnProperty" || fragment === "__proto__") {
      assert.equal(listed.code, "no_such_idea", JSON.stringify(listed));
      continue;
    }
    assert.equal(listed.ideas?.[0]?.idea_id, newId, `${fragment}: ${JSON.stringify(listed)}`);
    const refined = gdd(root, ["idea", "refine", "--idea", fragment, "--title", `Title via ${fragment}`]);
    assert.equal(refined.idea_id, newId, `${fragment}: ${JSON.stringify(refined)}`);
  }
  assert.notEqual(newId, oldId);
});

// verifies: B-f80ac8e0
test("a former_ids entry outside the idea pattern is unreadable_state naming the idea, not a match", () => {
  const root = fsWorkspace();
  const ideaId = capture(root, "Hand edited");
  const path = join(root, ".gdd/ideas", ideaId, "idea.json");
  const record = JSON.parse(readFileSync(path, "utf8"));
  for (const bad of [["not-an-idea"], "IDEA-2026-08-x", [ideaId.toLowerCase()], ["IDEA-2026-08-a", "IDEA-2026-08-a"]]) {
    writeFileSync(path, JSON.stringify({ ...record, former_ids: bad }));
    const refused = gdd(root, ["ideas", "--idea", "not-an-idea"]);
    assert.equal(refused.code, "unreadable_state", JSON.stringify(bad));
    assert.equal(refused.details.idea_id, ideaId);
  }
});

// verifies: B-f80ac8e0, B-382b77b1
test("one unreadable idea record is that idea's refusal alone: --idea on a healthy idea answers and warns, on the broken one refuses", () => {
  const root = fsWorkspace();
  const oldId = capture(root, "Healthy idea");
  const healthy = gdd(root, ["idea", "rename", "--idea", oldId, "--slug", "healthy renamed"]).idea_id;
  assert.equal(healthy, "IDEA-2026-08-healthy-renamed");
  const broken = capture(root, "Broken idea");
  const brokenPath = join(root, ".gdd/ideas", broken, "idea.json");
  const record = readFileSync(brokenPath, "utf8");
  const empty = "IDEA-2026-08-empty-directory";
  const shapes = {
    "conflict markers": () => writeFileSync(brokenPath, `<<<<<<< HEAD\n${record}=======\n${record}>>>>>>> other\n`),
    "an empty idea directory": () => { writeFileSync(brokenPath, record); mkdirSync(join(root, ".gdd/ideas", empty)); },
  };
  for (const [shape, breakIt] of Object.entries(shapes)) {
    breakIt();
    const brokenId = shape === "conflict markers" ? broken : empty;
    for (const given of [healthy, "healthy", oldId]) {
      const run = spawnSync(process.execPath, [controller, "--workspace", root, "--actor", "tester", "idea", "refine", "--idea", given, "--risk", `seen via ${given}`, "--now", NOW], { encoding: "utf8" });
      const refined = JSON.parse(run.stdout);
      assert.equal(refined.ok, true, `${shape}, ${given}: ${run.stdout}`);
      assert.equal(refined.idea_id, healthy);
      assert.deepEqual(refined.warnings.map((warning) => [warning.code, warning.idea_id]), [["idea_unreadable", brokenId]], shape);
      assert.ok(refined.warnings[0].message.startsWith(`${brokenId} cannot be read and was left out of resolving --idea ${given}`), shape);
      assert.ok(run.stderr.startsWith(`warning: Description unavailable (${brokenId}) — `), shape);
      assert.ok(run.stderr.includes(` cannot be read and was left out of resolving --idea ${given}`), shape);
    }
    const listed = gdd(root, ["goals", "--idea", "healthy"]);
    assert.equal(listed.idea, healthy, shape);
    assert.equal(listed.warnings.length, 1, `${shape}: one warning however often the fragment is resolved`);
    for (const given of [brokenId, brokenId.slice("IDEA-2026-08-".length), "matches-nothing-readable"]) {
      const refused = gdd(root, ["ideas", "--idea", given]);
      assert.equal(refused.code, "unreadable_state", `${shape}, ${given}: ${JSON.stringify(refused)}`);
      assert.equal(refused.details.idea_id, brokenId);
      assert.equal(refused.details.given, given);
      assert.equal(refused.details.cause, shape === "conflict markers" ? "state_file_conflicted" : "unknown_idea");
      if (shape === "conflict markers") {
        assert.equal(refused.details.line, 1);
        assert.ok(refused.details.path.endsWith(`${broken}/idea.json`), JSON.stringify(refused.details));
      }
    }
    const ambiguous = gdd(root, ["ideas", "--idea", "IDEA-2026-08"]);
    assert.equal(ambiguous.code, "ambiguous_id", shape);
    assert.deepEqual(ambiguous.details.unreadable, [brokenId]);
    // minting still needs every held identifier, so capture keeps refusing
    assert.equal(gdd(root, ["idea", "capture", "--title", "Another", "--need", "a need long enough to validate here"]).details.idea_id, brokenId, shape);
    const rename = gdd(root, ["idea", "rename", "--idea", healthy, "--slug", "not while broken"]);
    assert.equal(rename.ok, false, shape);
    assert.equal(rename.details.idea_id, brokenId, shape);
    assert.equal(gdd(root, ["ideas"]).ok, false, `${shape}: the full listing still refuses rather than hiding the record`);
  }
});

// verifies: B-cd6450e7, B-18e49cc7, B-f80ac8e0, B-98945e1a
test("idea rename in ref mode writes the new ref, deletes the old one on the remote, and a second clone prunes it", () => {
  const { a, b } = refClones();
  const oldId = capture(a, "Ref named idea");
  assert.deepEqual(gdd(b, ["ideas"]).ideas.map((idea) => idea.id), [oldId]);
  const beforeEvents = readEntityFiles(a, "origin", `refs/gdd/ideas/${oldId}`).files["events.jsonl"];

  const renamed = gdd(a, ["idea", "rename", "--idea", oldId, "--slug", "ref better name"]);
  assert.equal(renamed.ok, true, JSON.stringify(renamed));
  const newId = renamed.idea_id;
  assert.equal(newId, "IDEA-2026-08-ref-better-name");
  assert.equal(lsRemote(a, `refs/gdd/ideas/${oldId}`), "");
  assert.equal(lsRemote(a, `refs/gdd/ideas/${newId}`).split("\n").length, 1);
  assert.equal(localRef(a, `refs/gdd/ideas/${oldId}`), null);
  const { files } = readEntityFiles(a, "origin", `refs/gdd/ideas/${newId}`);
  const record = JSON.parse(files["idea.json"]);
  assert.equal(record.id, newId);
  assert.deepEqual(record.former_ids, [oldId]);
  assert.ok(files["events.jsonl"].startsWith(beforeEvents));
  assert.equal(JSON.parse(files["events.jsonl"].trim().split("\n").at(-1)).type, "idea.renamed");
  assert.deepEqual(gdd(a, ["ideas"]).ideas.map((idea) => idea.id), [newId]);
  assert.equal(gdd(a, ["audit", "--all"]).ok, true);

  // b still holds the old ref locally until it lists again, which prunes it
  assert.ok(localRef(b, `refs/gdd/ideas/${oldId}`));
  assert.deepEqual(gdd(b, ["ideas"]).ideas.map((idea) => idea.id), [newId]);
  assert.equal(localRef(b, `refs/gdd/ideas/${oldId}`), null);
  assert.equal(gdd(b, ["idea", "refine", "--idea", oldId, "--risk", "from b"]).idea_id, newId);
});

// verifies: B-cd6450e7
test("a remote that refuses deletions rejects the whole atomic rename: ref_push_failed, nothing written anywhere", () => {
  const { a, remote } = refClones();
  const oldId = capture(a, "Undo probe");
  const oldRef = `refs/gdd/ideas/${oldId}`;
  const newRef = "refs/gdd/ideas/IDEA-2026-08-undo-target";
  const before = readEntityFiles(a, "origin", oldRef);
  const hook = join(remote, "hooks/pre-receive");
  writeFileSync(hook, `#!/bin/sh\nwhile read old new ref; do case "$new" in *[!0]*) ;; *) echo "deletes refused" >&2; exit 1;; esac; done\n`);
  chmodSync(hook, 0o755);
  const refused = gdd(a, ["idea", "rename", "--idea", oldId, "--slug", "undo target"]);
  assert.equal(refused.code, "ref_push_failed", JSON.stringify(refused));
  assert.notEqual(refused.status, 0);
  assert.equal(localRef(a, newRef), null);
  assert.equal(lsRemote(a, newRef), "");
  const after = readEntityFiles(a, "origin", oldRef, { fetch: true });
  assert.equal(after.commit, before.commit);
  assert.deepEqual(after.files, before.files);
  assert.deepEqual(gdd(a, ["ideas"]).ideas.map((idea) => idea.id), [oldId]);
});

// verifies: B-cd6450e7
test("renameEntityRef refuses ref_conflict when another clone moved the old ref, even past a stale local view, writing nothing", () => {
  const { a, b } = refClones();
  const oldId = capture(a, "Raced idea");
  const oldRef = `refs/gdd/ideas/${oldId}`;
  const newRef = "refs/gdd/ideas/IDEA-2026-08-raced-target";
  const expected = localRef(a, oldRef);
  assert.equal(gdd(b, ["idea", "refine", "--idea", oldId, "--risk", "from b"]).ok, true);
  const moved = lsRemote(a, oldRef).split(/\s/)[0];
  assert.notEqual(moved, expected);
  // a's fetch is suppressed, so only the push's lease can see the move
  const { env, dir, installInProcess } = fakeGitEnv(`case "$*" in *"fetch"*) exit 0;; esac`);
  const originalPath = process.env.PATH;
  process.env.PATH = env.PATH ?? originalPath;
  const restoreInProcess = installInProcess();
  try {
    assert.throws(
      () => renameEntityRef(a, "origin", oldRef, newRef, { "idea.json": "{}" }, { expected, actor: "a", now: NOW, message: "idea.renamed" }),
      (error) => error.code === "ref_conflict",
    );
  } finally {
    restoreInProcess();
    process.env.PATH = originalPath;
    rmSync(dir, { recursive: true, force: true });
  }
  assert.equal(lsRemote(a, oldRef).split(/\s/)[0], moved);
  assert.equal(lsRemote(a, newRef), "");
  assert.equal(localRef(a, newRef), null);
  assert.equal(localRef(a, oldRef), expected);
  assert.throws(() => renameEntityRef(a, "-x", oldRef, newRef, {}, { expected, actor: "a", now: NOW, message: "m" }), (error) => error.code === "invalid_remote");
});

// verifies: B-cd6450e7, B-18e49cc7
test("a local ref lock after the atomic push succeeds is ref_write_failed; the remote holds only the new ref and gdd ideas heals the view", () => {
  const { a } = refClones();
  const oldId = capture(a, "Locked idea");
  const oldRef = `refs/gdd/ideas/${oldId}`;
  const newId = "IDEA-2026-08-locked-target";
  const { env, dir } = fakeGitEnv(`case "$*" in *"update-ref -d ${oldRef}"*) echo "fatal: cannot lock ref" >&2; exit 1;; esac`);
  try {
    const refused = gdd(a, ["idea", "rename", "--idea", oldId, "--slug", "locked target"], { env });
    assert.equal(refused.code, "ref_write_failed", JSON.stringify(refused));
    assert.match(refused.message, /gdd ideas/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  assert.equal(lsRemote(a, oldRef), "");
  assert.equal(lsRemote(a, `refs/gdd/ideas/${newId}`).split("\n").length, 1);
  assert.deepEqual(gdd(a, ["ideas"]).ideas.map((idea) => idea.id), [newId]);
  assert.equal(localRef(a, oldRef), null);
});

// verifies: B-18e49cc7
test("listRefs prunes a local ref the remote no longer has, while the remote still holds other idea refs", () => {
  const { a, b } = refClones();
  const ref = "refs/gdd/ideas/IDEA-2026-08-gone";
  writeEntityFiles(a, "origin", ref, { "idea.json": "{}" }, { base: null, actor: "a", now: NOW, message: "capture" });
  writeEntityFiles(a, "origin", "refs/gdd/ideas/IDEA-2026-08-kept", { "idea.json": "{}" }, { base: null, actor: "a", now: NOW, message: "capture" });
  assert.deepEqual(listRefs(b, "origin", "refs/gdd/ideas/").sort(), ["IDEA-2026-08-gone", "IDEA-2026-08-kept"]);
  execFileSync("git", ["push", "--quiet", "origin", `:${ref}`], { cwd: a, stdio: "pipe" });
  assert.deepEqual(listRefs(b, "origin", "refs/gdd/ideas/"), ["IDEA-2026-08-kept"]);
  assert.equal(localRef(b, ref), null);
});

// verifies: B-e8c3f11b
test("a rejected push whose local rollback also fails is reported, not left silent", () => {
  const { a } = refClones();
  const ref = "refs/gdd/ideas/IDEA-2026-08-rollback";
  const { env, dir, installInProcess } = fakeGitEnv(`case "$*" in *"push"*"${ref}"*) echo "remote: declined" >&2; exit 1;; *"update-ref -d ${ref}"*) echo "fatal: cannot lock" >&2; exit 1;; esac`);
  const originalPath = process.env.PATH;
  process.env.PATH = env.PATH ?? originalPath;
  const restoreInProcess = installInProcess();
  try {
    assert.throws(
      () => writeEntityFiles(a, "origin", ref, { "idea.json": "{}" }, { base: null, actor: "a", now: NOW, message: "capture" }),
      (error) => error.code === "ref_write_failed" && /rollback/.test(error.message),
    );
  } finally {
    restoreInProcess();
    process.env.PATH = originalPath;
    rmSync(dir, { recursive: true, force: true });
  }
});

// verifies: B-e8c3f11b, B-cd6450e7
test("an ordinary idea write leased on its base cannot recreate a ref another clone renamed away", () => {
  const { a, b } = refClones();
  const oldId = capture(a, "Leased write");
  const oldRef = `refs/gdd/ideas/${oldId}`;
  assert.deepEqual(gdd(b, ["ideas"]).ideas.map((idea) => idea.id), [oldId]);
  const stale = localRef(b, oldRef);
  const renamed = gdd(a, ["idea", "rename", "--idea", oldId, "--slug", "leased successor"]);
  assert.equal(renamed.ok, true, JSON.stringify(renamed));
  // b's fetch is suppressed, standing in for a rename landing between b's read and its push
  const { env, dir } = fakeGitEnv(`case "$*" in *"fetch"*) exit 0;; esac`);
  const originalPath = process.env.PATH;
  process.env.PATH = env.PATH;
  try {
    assert.throws(
      () => writeEntityFiles(b, "origin", oldRef, { "idea.json": "{}" }, { base: stale, actor: "b", now: NOW, message: "idea.refined" }),
      (error) => error.code === "ref_conflict",
    );
  } finally {
    process.env.PATH = originalPath;
    rmSync(dir, { recursive: true, force: true });
  }
  assert.equal(lsRemote(b, oldRef), "");
  assert.equal(localRef(b, oldRef), stale);
  assert.deepEqual(gdd(b, ["ideas"]).ideas.map((idea) => idea.id), [renamed.idea_id]);
});

/** A checkout still holding an idea's pre-migration files, after another checkout migrated and renamed it. */
function staleCheckout({ refModeAlready }) {
  const { a, b } = refClones();
  for (const clone of [a, b]) rmSync(join(clone, ".gdd/storage.json"));
  const oldId = capture(a, "Old checkout idea");
  cpSync(join(a, ".gdd/ideas", oldId), join(b, ".gdd/ideas", oldId), { recursive: true });
  assert.equal(gdd(a, ["idea", "migrate-storage"]).ok, true);
  const renamed = gdd(a, ["idea", "rename", "--idea", oldId, "--slug", "new checkout name"]);
  assert.equal(renamed.ok, true, JSON.stringify(renamed));
  if (refModeAlready) writeFileSync(join(b, ".gdd/storage.json"), JSON.stringify({ mode: "ref", remote: "origin" }));
  return { a, b, oldId, newId: renamed.idea_id };
}

function migrationKeepsRenamedRef(refModeAlready) {
  const { b, oldId, newId } = staleCheckout({ refModeAlready });
  const migrated = gdd(b, ["idea", "migrate-storage"]);
  assert.equal(migrated.ok, true, JSON.stringify(migrated));
  assert.deepEqual(migrated.already, []);
  assert.deepEqual(migrated.pending, []);
  assert.ok(migrated.changes.includes(`-.gdd/ideas/${oldId} (kept: carried by refs/gdd/ideas/${newId}, renamed from it)`), JSON.stringify(migrated.changes));
  assert.ok(!migrated.changes.some((line) => line.includes(`matches refs/gdd/ideas/${oldId}`)));
  assert.equal(lsRemote(b, `refs/gdd/ideas/${oldId}`), "");
  assert.equal(existsSync(join(b, ".gdd/ideas", oldId)), false);
  assert.deepEqual(gdd(b, ["ideas"]).ideas.map((idea) => idea.id), [newId]);
}

function migrationRefusesMissingEvents(refModeAlready) {
  const { b, oldId } = staleCheckout({ refModeAlready: false });
  assert.equal(gdd(b, ["idea", "refine", "--idea", oldId, "--risk", "only in b"]).ok, true);
  if (refModeAlready) writeFileSync(join(b, ".gdd/storage.json"), JSON.stringify({ mode: "ref", remote: "origin" }));
  const refused = gdd(b, ["idea", "migrate-storage"]);
  assert.equal(refused.code, "idea_ref_conflict", JSON.stringify(refused));
  assert.deepEqual(refused.details.conflicts, [oldId]);
  assert.equal(lsRemote(b, `refs/gdd/ideas/${oldId}`), "");
  assert.equal(existsSync(join(b, ".gdd/ideas", oldId)), true);
}

// verifies: B-03a81eed, B-eb54d7c0
test("migrate-storage (first migration) does not recreate a renamed idea's old ref", () => {
  migrationKeepsRenamedRef(false);
});

// verifies: B-03a81eed
test("migrate-storage (first migration) refuses a renamed idea whose local copy holds events the successor lacks", () => {
  migrationRefusesMissingEvents(false);
});

// verifies: B-03a81eed, B-eb54d7c0
test("migrate-storage (stray ideas under ref mode) does not recreate a renamed idea's old ref", () => {
  migrationKeepsRenamedRef(true);
});

// verifies: B-03a81eed
test("migrate-storage (stray ideas under ref mode) refuses a renamed idea whose local copy holds events the successor lacks", () => {
  migrationRefusesMissingEvents(true);
});

// verifies: B-03a81eed
test("migrate-storage refuses unreadable_state when a remote idea's former_ids is not a list of idea identifiers", () => {
  const { b } = staleCheckout({ refModeAlready: false });
  writeEntityFiles(b, "origin", "refs/gdd/ideas/IDEA-2026-08-malformed", { "idea.json": JSON.stringify({ former_ids: ["not an id"] }) }, { base: null, actor: "b", now: NOW, message: "probe" });
  const refused = gdd(b, ["idea", "migrate-storage"]);
  assert.equal(refused.code, "unreadable_state", JSON.stringify(refused));
  assert.equal(refused.details.idea_id, "IDEA-2026-08-malformed");
});

// verifies: B-cb76ae55
test("idea rename back to the idea's own former identifier succeeds in filesystem mode, and --idea resolves both names", () => {
  const root = fsWorkspace();
  const a = capture(root, "Alpha name");
  const b = "IDEA-2026-08-beta-name";
  assert.equal(gdd(root, ["idea", "rename", "--idea", a, "--slug", "Beta name"]).ok, true);
  const back = gdd(root, ["idea", "rename", "--idea", b, "--slug", "Alpha name"], { now: LATER });
  assert.equal(back.ok, true, JSON.stringify(back));
  assert.equal(back.idea_id, a);
  assert.equal(back.former_id, b);
  assert.equal(existsSync(join(root, ".gdd/ideas", b)), false);
  const record = JSON.parse(readFileSync(join(root, ".gdd/ideas", a, "idea.json"), "utf8"));
  assert.deepEqual(record.former_ids, [b]);
  const last = JSON.parse(readFileSync(join(root, ".gdd/ideas", a, "events.jsonl"), "utf8").trim().split("\n").at(-1));
  assert.deepEqual(last.payload, { from: b, to: a });
  assert.equal(gdd(root, ["ideas", "--idea", a]).ideas[0].idea_id, a);
  assert.equal(gdd(root, ["ideas", "--idea", b]).ideas[0].idea_id, a);
  assert.equal(gdd(root, ["audit", "--all"]).ok, true);
});

// verifies: B-cb76ae55
test("idea rename back to the idea's own former identifier succeeds in ref mode, moving the ref back", () => {
  const { a: clone } = refClones();
  const a = capture(clone, "Alpha name");
  const b = "IDEA-2026-08-beta-name";
  assert.equal(gdd(clone, ["idea", "rename", "--idea", a, "--slug", "Beta name"]).ok, true);
  const back = gdd(clone, ["idea", "rename", "--idea", b, "--slug", "Alpha name"], { now: LATER });
  assert.equal(back.ok, true, JSON.stringify(back));
  assert.ok(lsRemote(clone, `refs/gdd/ideas/${a}`));
  assert.equal(lsRemote(clone, `refs/gdd/ideas/${b}`), "");
  const { files } = readEntityFiles(clone, "origin", `refs/gdd/ideas/${a}`, { fetch: true });
  assert.deepEqual(JSON.parse(files["idea.json"]).former_ids, [b]);
  assert.equal(gdd(clone, ["ideas", "--idea", b]).ideas[0].idea_id, a);
});

// verifies: B-ed7470ab
test("idea rename refuses unreadable_state naming the field for a plan_ids or goal_ids that is not an array, writing nothing", () => {
  const root = fsWorkspace();
  const id = capture(root, "Malformed fields");
  const path = join(root, ".gdd/ideas", id, "idea.json");
  const original = JSON.parse(readFileSync(path, "utf8"));
  for (const field of ["plan_ids", "goal_ids"]) {
    for (const [label, mutate] of [
      ["absent", (record) => { delete record[field]; }],
      ["null", (record) => { record[field] = null; }],
      ["string", (record) => { record[field] = "PLAN-x"; }],
      ["empty string", (record) => { record[field] = ""; }],
      ["object", (record) => { record[field] = { length: 0 }; }],
    ]) {
      const record = structuredClone(original);
      mutate(record);
      writeFileSync(path, JSON.stringify(record, null, 2));
      const before = fsFiles(root, id);
      const result = spawnSync(process.execPath, [controller, "--workspace", root, "--actor", "tester", "idea", "rename", "--idea", id, "--slug", "Elsewhere", "--now", NOW], { encoding: "utf8" });
      assert.equal(result.status, 1, `${field} ${label}: ${result.stdout}${result.stderr}`);
      assert.equal(result.stderr, "", `${field} ${label}`);
      const refused = JSON.parse(result.stdout);
      assert.equal(refused.code, "unreadable_state", `${field} ${label}`);
      assert.deepEqual(refused.details, { idea_id: id, field }, `${field} ${label}`);
      assert.deepEqual(fsFiles(root, id), before, `${field} ${label}`);
      assert.equal(existsSync(join(root, ".gdd/ideas/IDEA-2026-08-elsewhere")), false);
    }
  }
  // the order: idea_not_open first, and unreadable_state before idea_peeled
  writeFileSync(path, JSON.stringify({ ...original, plan_ids: "PLAN-x", goal_ids: ["GOAL-2026-08-x"] }, null, 2));
  assert.equal(gdd(root, ["idea", "rename", "--idea", id, "--slug", "Elsewhere"]).code, "unreadable_state");
  writeFileSync(path, JSON.stringify({ ...original, status: "parked", plan_ids: "PLAN-x" }, null, 2));
  assert.equal(gdd(root, ["idea", "rename", "--idea", id, "--slug", "Elsewhere"]).code, "idea_not_open");
});

// verifies: B-ed7470ab
test("idea to-plan on an idea whose plan_ids is a string or an object refuses unreadable_state naming the field, writing no plan", () => {
  for (const malformed of ["PLAN-xxxxxx", { length: 0 }]) {
    const root = fsWorkspace();
    const id = capture(root, "Malformed plan ids");
    const path = join(root, ".gdd/ideas", id, "idea.json");
    writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, "utf8")), plan_ids: malformed }, null, 2));
    const before = fsFiles(root, id);
    const result = spawnSync(process.execPath, [controller, "--workspace", root, "--actor", "tester", "idea", "to-plan", "--idea", id, "--now", NOW], { encoding: "utf8" });
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.equal(result.stderr, "");
    const refused = JSON.parse(result.stdout);
    assert.equal(refused.code, "unreadable_state");
    assert.deepEqual(refused.details, { idea_id: id, field: "plan_ids" });
    assert.deepEqual(fsFiles(root, id), before);
    assert.equal(existsSync(join(root, ".gdd/plans")) && readdirSync(join(root, ".gdd/plans")).length > 0, false);
  }
});

// verifies: B-ed7470ab
test("idea to-plan --dry-run refuses a non-array plan_ids exactly as the applied command does", () => {
  const root = fsWorkspace();
  const id = capture(root, "Malformed dry run");
  const path = join(root, ".gdd/ideas", id, "idea.json");
  writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, "utf8")), plan_ids: "PLAN-xxxxxx" }, null, 2));
  for (const args of [["idea", "to-plan", "--idea", id, "--dry-run"], ["plan", "new", "--idea", id, "--dry-run"]]) {
    const refused = gdd(root, args);
    assert.equal(refused.code, "unreadable_state", `${args.join(" ")}: ${JSON.stringify(refused)}`);
    assert.deepEqual(refused.details, { idea_id: id, field: "plan_ids" });
  }
});

// verifies: B-5eda26cb
test("idea refine refuses a flag it does not read by name instead of reporting no_change", () => {
  const workspace = fsWorkspace();
  const ideaId = capture(workspace, "Unknown refine flag");
  const before = fsFiles(workspace, ideaId);
  const retire = gdd(workspace, ["idea", "refine", "--idea", ideaId, "--retire-constraint", "old constraint"]);
  assert.equal(retire.code, "unknown_flag", JSON.stringify(retire));
  assert.deepEqual(retire.details, { command: "idea refine", flag: "retire-constraint" });
  assert.match(retire.message, /--clear-constraints/);
  const typo = gdd(workspace, ["idea", "refine", "--idea", ideaId, "--risk", "a real change", "--constriant", "typo"]);
  assert.equal(typo.code, "unknown_flag", JSON.stringify(typo));
  assert.equal(typo.details.flag, "constriant");
  assert.doesNotMatch(typo.message, /clear-constraints/);
  assert.deepEqual(fsFiles(workspace, ideaId), before);
  assert.equal(gdd(workspace, ["idea", "refine", "--idea", ideaId, "--risk", "a real change"]).ok, true);
});
