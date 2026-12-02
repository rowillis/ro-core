// Process designer: Rodney Willis
import { fixtureDir } from "./fixture-temp.mjs";
import { createFakeGit } from "./fakegit-fixture.mjs";
import assert from "node:assert/strict";
import childProcess, { execFileSync, spawnSync } from "node:child_process";
import fs, { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import test from "node:test";
import { syncBuiltinESMExports } from "node:module";
import { isUtf8 } from "node:buffer";

import { ideaFilesFromWorkspace, migrateIdeaToRef, readIdea, remoteSuccessors, sameIdeaFiles, storageConfig, writeSharedStorageMarker } from "../lib/ideastore.mjs";
import { fileURLToPath } from "node:url";
import {
  assertSafeRemote, gitCommonDir, gitProcessEnv, listRefs, readEntityFiles, readSharedConfig, writeEntityFiles, writeSharedConfig,
} from "../lib/refstore.mjs";

/**
 * A `git` look-alike placed ahead of the real one on `PATH`, so a unit-level
 * call into refstore.mjs (not the whole `gdd` CLI) can be steered without a
 * real-world git failure to trigger it. `script` receives the exact argv
 * `runGit` invoked; printing to stderr and exiting non-zero mimics a git
 * failure, and anything else falls through to the real git binary. Returns a
 * `restore()` that must be called (in a `finally`) to put `PATH` back.
 */
function withFakeGit(script) {
  const fake = createFakeGit(script, { prefix: "gdd-fakegit-" });
  const restore = fake.installInProcess();
  return () => {
    restore();
    rmSync(fake.dir, { recursive: true, force: true });
  };
}

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));

/** A bare repo standing in for a shared remote, plus two independent clones of it. */
function twoClones() {
  const root = fixtureDir("gdd-refstore-");
  const remote = join(root, "remote.git");
  execFileSync("git", ["init", "--quiet", "--bare", remote], { stdio: "pipe" });
  const a = join(root, "a");
  const b = join(root, "b");
  execFileSync("git", ["clone", "--quiet", remote, a], { stdio: "pipe" });
  execFileSync("git", ["clone", "--quiet", remote, b], { stdio: "pipe" });
  return { root, remote, a, b };
}

function refMode(workspace) {
  mkdirSync(join(workspace, ".gdd"), { recursive: true });
  writeFileSync(join(workspace, ".gdd/storage.json"), JSON.stringify({ mode: "ref", remote: "origin" }));
}

/**
 * One repository with a real "origin" it can push to, plus a linked
 * `git worktree add` checkout of it — the shape that actually shares
 * `.git/config`, unlike two independent clones of the same remote
 * (`twoClones`, above), which each get their own.
 */
function repoWithWorktree() {
  const root = fixtureDir("gdd-refstore-");
  const remote = join(root, "remote.git");
  execFileSync("git", ["init", "--quiet", "--bare", remote], { stdio: "pipe" });
  const primary = join(root, "primary");
  execFileSync("git", ["clone", "--quiet", remote, primary], { stdio: "pipe" });
  execFileSync("git", ["-C", primary, "config", "user.email", "tester@example.com"], { stdio: "pipe" });
  execFileSync("git", ["-C", primary, "config", "user.name", "tester"], { stdio: "pipe" });
  writeFileSync(join(primary, "README.md"), "seed\n");
  execFileSync("git", ["-C", primary, "add", "README.md"], { stdio: "pipe" });
  execFileSync("git", ["-C", primary, "commit", "--quiet", "-m", "seed"], { stdio: "pipe" });
  const worktree = join(root, "worktree");
  execFileSync("git", ["-C", primary, "worktree", "add", "--quiet", "-b", "wt", worktree], { stdio: "pipe" });
  return { root, remote, primary, worktree };
}

/** The value of one key in the config file `git rev-parse --git-common-dir` names for `workspace`. */
function sharedConfigValue(workspace, key) {
  const commonDir = execFileSync("git", ["-C", workspace, "rev-parse", "--git-common-dir"], { encoding: "utf8" }).trim();
  const path = join(resolve(workspace, commonDir), "config");
  try {
    return execFileSync("git", ["config", "--file", path, "--get", key], { encoding: "utf8" }).trim();
  } catch {
    return null;
  }
}

/** Write one key straight into the shared config file, bypassing the controller — for setting up a fixture. */
function writeSharedConfigValue(workspace, key, value) {
  const commonDir = execFileSync("git", ["-C", workspace, "rev-parse", "--git-common-dir"], { encoding: "utf8" }).trim();
  const path = join(resolve(workspace, commonDir), "config");
  execFileSync("git", ["config", "--file", path, key, value], { stdio: "pipe" });
}

function gdd(workspace, args, { now = null, env = process.env } = {}) {
  const argv = ["--workspace", workspace, "--actor", "tester", ...args];
  if (now) argv.push("--now", now);
  const result = spawnSync(process.execPath, [controller, ...argv], { encoding: "utf8", env });
  assert.ok(result.stdout, `no output from: ${args.join(" ")}\n${result.stderr}`);
  return { ...JSON.parse(result.stdout), status: result.status };
}

function unreadableEnv(target) {
  const targetNorm = target.replace(/\\/g, "/");
  const preload = "data:text/javascript," + encodeURIComponent(`
    import fs from "node:fs";
    import cp from "node:child_process";
    import { syncBuiltinESMExports } from "node:module";
    const norm = (p) => {
      const s = String(p);
      try { return fs.realpathSync.native(s).replace(/\\\\/g, "/").toLowerCase(); }
      catch { return s.replace(/\\\\/g, "/").toLowerCase(); }
    };
    const t = norm(${JSON.stringify(targetNorm)});
    const matches = (p) => { const n = norm(p); return n === t || n.startsWith(t + "/"); };
    const deny = (syscall, p) => Object.assign(new Error("EACCES: permission denied"), { code: "EACCES", errno: -4092, syscall, path: String(p) });
    for (const fn of ["statSync", "lstatSync", "accessSync", "readdirSync"]) {
      const orig = fs[fn];
      fs[fn] = (p, ...rest) => { if (matches(p)) throw deny(fn, p); return orig(p, ...rest); };
    }
    const realExec = cp.execFileSync;
    cp.execFileSync = (file, args, opts) => {
      if (/(?:^|[\\\\/])git(?:\\.exe)?$/i.test(String(file)) && Array.isArray(args) && (args.includes("rev-parse") || args.includes("config"))) {
        const e = new Error("failed"); e.stderr = "fatal: not a git repository"; e.status = 128; throw e;
      }
      return realExec(file, args, opts);
    };
    syncBuiltinESMExports();
  `);
  return { ...process.env, NODE_OPTIONS: [process.env.NODE_OPTIONS, `--import=${preload}`].filter(Boolean).join(" ") };
}

// verifies: B-e3661ff7
test("two clones can each write a different ref without contending", () => {
  const { a, b } = twoClones();
  const c1 = writeEntityFiles(a, "origin", "refs/gdd/ideas/IDEA-A", { "idea.json": '{"n":1}' }, { base: null, actor: "a", now: "2026-08-14T09:00:00Z", message: "capture" });
  const c2 = writeEntityFiles(b, "origin", "refs/gdd/ideas/IDEA-B", { "idea.json": '{"n":2}' }, { base: null, actor: "b", now: "2026-08-14T09:00:05Z", message: "capture" });

  const readFromA = readEntityFiles(a, "origin", "refs/gdd/ideas/IDEA-B", { fetch: true });
  assert.equal(readFromA.commit, c2);
  assert.equal(readFromA.files["idea.json"], '{"n":2}');
  const readFromB = readEntityFiles(b, "origin", "refs/gdd/ideas/IDEA-A", { fetch: true });
  assert.equal(readFromB.commit, c1);
  assert.equal(readFromB.files["idea.json"], '{"n":1}');
});

// verifies: B-fd9f60c8
test("a write against a stale base is refused, not silently overwritten", () => {
  const { a, b } = twoClones();
  const base = writeEntityFiles(a, "origin", "refs/gdd/ideas/IDEA-X", { "idea.json": '{"n":1}' }, { base: null, actor: "a", now: "2026-08-14T09:00:00Z", message: "capture" });

  // a moves the ref forward; b never learns about it before attempting its own write
  const afterA = writeEntityFiles(a, "origin", "refs/gdd/ideas/IDEA-X", { "idea.json": '{"n":2}' }, { base, actor: "a", now: "2026-08-14T09:01:00Z", message: "refine" });

  assert.throws(
    () => writeEntityFiles(b, "origin", "refs/gdd/ideas/IDEA-X", { "idea.json": '{"n":99}' }, { base, actor: "b", now: "2026-08-14T09:01:05Z", message: "refine, stale" }),
    (error) => error.code === "ref_conflict",
  );

  // a's write must still be exactly what is on the remote -- nothing lost, nothing clobbered
  const remoteState = readEntityFiles(a, "origin", "refs/gdd/ideas/IDEA-X", { fetch: true });
  assert.equal(remoteState.commit, afterA);
  assert.equal(remoteState.files["idea.json"], '{"n":2}');

  // b retries against fresh state and succeeds
  const fresh = readEntityFiles(b, "origin", "refs/gdd/ideas/IDEA-X", { fetch: true });
  const retried = writeEntityFiles(b, "origin", "refs/gdd/ideas/IDEA-X", { "idea.json": '{"n":3}' }, { base: fresh.commit, actor: "b", now: "2026-08-14T09:02:00Z", message: "refine, retried" });
  assert.ok(retried);
});

// verifies: B-adc57807
test("idea capture in ref mode is visible from a second workspace without it fetching by hand", () => {
  const { a, b } = twoClones();
  refMode(a);
  refMode(b);
  gdd(a, ["init"]);
  gdd(b, ["init"]);

  const captured = gdd(a, ["idea", "capture", "--title", "onboarding drop-off", "--need", "new teams abandon setup at the credentials step"], { now: "2026-08-14T09:00:00Z" });
  assert.equal(captured.ok, true);

  // b's clone has never run `git fetch` at all -- listing ideas has to discover
  // what exists, so unlike a single already-identified read it always fetches.
  const seenFromB = gdd(b, ["ideas"]);
  assert.deepEqual(seenFromB.ideas.map((idea) => idea.id), [captured.idea_id]);
});

// verifies: B-28031a31, B-0020eda7
test("a tag added in one ref-mode clone is listed by ideas --tag in a second clone that never fetched by hand", () => {
  const { a, b } = twoClones();
  refMode(a);
  refMode(b);
  gdd(a, ["init"]);
  gdd(b, ["init"]);

  const tagged = gdd(a, ["idea", "capture", "--title", "onboarding drop-off", "--need", "new teams abandon setup at the credentials step"], { now: "2026-08-14T09:00:00Z" });
  const untagged = gdd(a, ["idea", "capture", "--title", "slow exports", "--need", "large exports time out before they finish"], { now: "2026-08-14T09:00:05Z" });
  const refined = gdd(a, ["idea", "refine", "--idea", tagged.idea_id, "--tag", "onboarding"], { now: "2026-08-14T09:01:00Z" });
  assert.equal(refined.ok, true, JSON.stringify(refined));

  const seenFromB = gdd(b, ["ideas", "--tag", "onboarding"]);
  assert.equal(seenFromB.ok, true, JSON.stringify(seenFromB));
  assert.deepEqual(seenFromB.ideas.map((idea) => idea.id), [tagged.idea_id]);
  assert.deepEqual(seenFromB.ideas[0].tags, ["onboarding"]);
  assert.ok(gdd(b, ["ideas"]).ideas.some((idea) => idea.id === untagged.idea_id));
});

// verifies: B-1ca3ca5b
test("sequential refines from two workspaces both land -- the controller fetches before it reads", () => {
  const { a, b } = twoClones();
  refMode(a);
  refMode(b);
  gdd(a, ["init"]);
  gdd(b, ["init"]);

  const captured = gdd(a, ["idea", "capture", "--title", "onboarding drop-off", "--need", "credentials step drop-off"], { now: "2026-08-14T09:00:00Z" });
  execFileSync("git", ["fetch", "--quiet", "origin", "+refs/gdd/*:refs/gdd/*"], { cwd: b, stdio: "pipe" });

  const fromB = gdd(b, ["idea", "refine", "--idea", captured.idea_id, "--risk", "shortening the flow could weaken key hygiene"], { now: "2026-08-14T09:01:00Z" });
  assert.equal(fromB.event.payload.revision, 2);

  // a never manually fetched; idea refine still succeeds because reading before a
  // mutation always fetches first (unlike a plain portfolio read)
  const fromA = gdd(a, ["idea", "refine", "--idea", captured.idea_id, "--risk", "a different risk entirely"], { now: "2026-08-14T09:02:00Z" });
  assert.equal(fromA.ok, true);
  assert.equal(fromA.event.payload.revision, 3);

  const finalRead = readEntityFiles(a, "origin", `refs/gdd/ideas/${captured.idea_id}`, { fetch: true });
  const idea = JSON.parse(finalRead.files["idea.json"]);
  assert.equal(idea.revision, 3);
  assert.deepEqual(idea.risks, ["shortening the flow could weaken key hygiene", "a different risk entirely"]);
});

// verifies: B-653a6aac
test("idea migrate-storage moves working-tree ideas to refs and leaves nothing local behind", () => {
  const { a, b } = twoClones();
  gdd(a, ["init"]);
  const first = gdd(a, ["idea", "capture", "--title", "onboarding drop-off", "--need", "credentials step drop-off"], { now: "2026-08-14T09:00:00Z" });
  const second = gdd(a, ["idea", "capture", "--title", "billing export bug", "--need", "missing line items"], { now: "2026-08-14T09:00:05Z" });
  assert.equal(existsSync(join(a, ".gdd/ideas", first.idea_id)), true);

  const dryRun = gdd(a, ["idea", "migrate-storage", "--dry-run"]);
  assert.equal(dryRun.applied, false);
  assert.deepEqual(dryRun.moved.sort(), [first.idea_id, second.idea_id].sort());
  assert.equal(existsSync(join(a, ".gdd/storage.json")), false, "a dry run must not flip storage mode");

  const migrated = gdd(a, ["idea", "migrate-storage"]);
  assert.equal(migrated.applied, true);
  assert.equal(existsSync(join(a, ".gdd/ideas", first.idea_id)), false, "the working-tree copy must be gone once its ref is confirmed");
  assert.deepEqual(JSON.parse(readFileSync(join(a, ".gdd/storage.json"), "utf8")), { mode: "ref", remote: "origin" });

  // a second workspace that never ran the migration can still read the result once it fetches
  refMode(b);
  gdd(b, ["init"]);
  const seenFromB = gdd(b, ["ideas"]);
  assert.deepEqual(seenFromB.ideas.map((idea) => idea.id).sort(), [first.idea_id, second.idea_id].sort());

  // migrate-storage also wrote the shared git-config marker every worktree of
  // this repository falls back to, in addition to the local file
  assert.equal(sharedConfigValue(a, "gdd.idea-storage.mode"), "ref");
  assert.equal(sharedConfigValue(a, "gdd.idea-storage.remote"), "origin");

  // re-running against an already-migrated workspace is a safe no-op: both
  // layers already agree, so nothing is written a second time
  const again = gdd(a, ["idea", "migrate-storage"]);
  assert.equal(again.ok, true, JSON.stringify(again));
  assert.equal(again.applied, false);
  assert.equal(again.already_ref_storage, true);
});

// verifies: B-653a6aac, B-eb54d7c0
test("idea migrate-storage backfills the shared marker for a workspace that migrated before this fix existed, then becomes a no-op", () => {
  const { primary: a } = repoWithWorktree();
  refMode(a); // local .gdd/storage.json already says ref, the way this repository's own primary checkout did before this fix
  gdd(a, ["init"]);
  assert.equal(sharedConfigValue(a, "gdd.idea-storage.mode"), null, "the shared marker does not exist yet");

  const backfilled = gdd(a, ["idea", "migrate-storage"]);
  assert.equal(backfilled.ok, true, JSON.stringify(backfilled));
  assert.equal(backfilled.applied, true);
  assert.equal(backfilled.already_ref_storage, undefined);
  assert.equal(sharedConfigValue(a, "gdd.idea-storage.mode"), "ref");
  assert.equal(sharedConfigValue(a, "gdd.idea-storage.remote"), "origin");
  // the local file already said ref -- only the shared marker is new, and it
  // did not exist at all, so this is a create, not a modify
  assert.deepEqual(backfilled.changes, ["+shared git config gdd.idea-storage.mode/.remote"]);

  const again = gdd(a, ["idea", "migrate-storage"]);
  assert.equal(again.ok, true, JSON.stringify(again));
  assert.equal(again.applied, false);
  assert.equal(again.already_ref_storage, true);
});

// verifies: B-653a6aac, B-eb54d7c0
test("idea migrate-storage re-run with no --remote falls back to origin, not the literal string 'null', when the local file omits remote entirely", () => {
  const { primary: a } = repoWithWorktree();
  mkdirSync(join(a, ".gdd"), { recursive: true });
  writeFileSync(join(a, ".gdd/storage.json"), JSON.stringify({ mode: "ref" })); // no remote field at all
  gdd(a, ["init"]);

  const backfilled = gdd(a, ["idea", "migrate-storage"]);
  assert.equal(backfilled.ok, true, JSON.stringify(backfilled));
  assert.equal(sharedConfigValue(a, "gdd.idea-storage.remote"), "origin");
  assert.equal(JSON.parse(readFileSync(join(a, ".gdd/storage.json"), "utf8")).remote, "origin");
  // the local file already existed (it just omitted `remote`) -- rewriting
  // it is a modify, not a create
  assert.ok(backfilled.changes.includes("~.gdd/storage.json"), JSON.stringify(backfilled.changes));
});

// verifies: B-53499658
test("a linked worktree with no local .gdd/storage.json sees every idea via the shared marker, and an idea captured there reaches the primary checkout", () => {
  const { primary, worktree } = repoWithWorktree();
  gdd(primary, ["init"]);
  const first = gdd(primary, [
    "idea", "capture", "--title", "onboarding drop-off", "--need", "credentials step drop-off",
  ], { now: "2026-08-14T09:00:00Z" });

  gdd(worktree, ["init"]);
  // before migrate-storage ever runs, the worktree is filesystem-mode like today -- correctly empty, since nothing is ref-backed yet
  assert.deepEqual(gdd(worktree, ["ideas"]).ideas, []);

  const migrated = gdd(primary, ["idea", "migrate-storage"]);
  assert.equal(migrated.applied, true);

  // the worktree has no local .gdd/storage.json at all, yet now sees the idea via the shared marker
  const seenFromWorktree = gdd(worktree, ["ideas"]);
  assert.deepEqual(seenFromWorktree.ideas.map((idea) => idea.id), [first.idea_id]);

  const second = gdd(worktree, [
    "idea", "capture", "--title", "billing export bug", "--need", "missing line items",
  ], { now: "2026-08-14T09:00:05Z" });
  assert.equal(second.ok, true, JSON.stringify(second));

  const seenFromPrimary = gdd(primary, ["ideas"]);
  assert.deepEqual(seenFromPrimary.ideas.map((idea) => idea.id).sort(), [first.idea_id, second.idea_id].sort());
});

// verifies: B-53499658
test("a local .gdd/storage.json override is honored even when the shared marker disagrees", () => {
  const { primary, worktree } = repoWithWorktree();
  gdd(primary, ["init"]);
  gdd(primary, [
    "idea", "capture", "--title", "onboarding drop-off", "--need", "credentials step drop-off",
  ], { now: "2026-08-14T09:00:00Z" });
  gdd(primary, ["idea", "migrate-storage"]); // writes the shared marker: mode ref

  // the worktree explicitly opts back into filesystem mode with its own local file
  mkdirSync(join(worktree, ".gdd"), { recursive: true });
  writeFileSync(join(worktree, ".gdd/storage.json"), JSON.stringify({ mode: "filesystem" }));
  gdd(worktree, ["init"]);

  // the shared marker really does say ref -- so an empty list below reflects
  // the local override winning, not the marker simply being absent
  assert.equal(sharedConfigValue(worktree, "gdd.idea-storage.mode"), "ref");

  // the local file wins: no working-tree idea here, not the ref-mode idea the shared marker would otherwise report
  assert.deepEqual(gdd(worktree, ["ideas"]).ideas, []);
});

// verifies: B-653a6aac, B-53499658
test("idea migrate-storage in a sibling worktree finds and migrates ideas the primary's run could never see, stranded there only by the inherited shared marker", () => {
  const { primary, worktree } = repoWithWorktree();
  gdd(primary, ["init"]);
  gdd(worktree, ["init"]);

  // captured in the worktree, on its own branch, before anything migrates --
  // this idea exists only on disk here, nowhere the primary's own
  // `listIdeaIds` (working-tree-only, at this point) could ever enumerate it
  const strandedIdea = gdd(worktree, [
    "idea", "capture", "--title", "checkout timeout", "--need", "payment step times out",
  ], { now: "2026-08-14T09:00:00Z" });
  const strandedDir = join(worktree, ".gdd/ideas", strandedIdea.idea_id);
  assert.equal(existsSync(strandedDir), true);

  // the primary migrates its own (empty) idea set and writes the shared
  // marker -- it never touched the worktree's working tree at all
  const primaryMigration = gdd(primary, ["idea", "migrate-storage"]);
  assert.equal(primaryMigration.applied, true);
  assert.deepEqual(primaryMigration.moved, []);

  // the worktree now inherits ref mode from the shared marker alone -- its
  // own unmigrated idea is invisible through every ordinary read, though it
  // is still sitting on disk exactly where it was captured
  assert.deepEqual(gdd(worktree, ["ideas"]).ideas, []);
  assert.equal(existsSync(strandedDir), true);

  // re-running migrate-storage in the worktree itself must find that stray
  // idea and actually migrate it, not just note that the two storage
  // markers already agree
  const worktreeMigration = gdd(worktree, ["idea", "migrate-storage"]);
  assert.equal(worktreeMigration.ok, true, JSON.stringify(worktreeMigration));
  assert.equal(worktreeMigration.applied, true);
  assert.equal(worktreeMigration.already_ref_storage, undefined);
  assert.deepEqual(worktreeMigration.moved, [strandedIdea.idea_id]);
  assert.deepEqual(worktreeMigration.pending, [strandedIdea.idea_id]);
  assert.deepEqual(worktreeMigration.already, []);
  assert.equal(existsSync(strandedDir), false, "the working-tree copy is removed once its ref is confirmed written");

  // the idea is visible again, from both the worktree and the primary
  assert.deepEqual(gdd(worktree, ["ideas"]).ideas.map((idea) => idea.id), [strandedIdea.idea_id]);
  assert.deepEqual(gdd(primary, ["ideas"]).ideas.map((idea) => idea.id), [strandedIdea.idea_id]);

  // a further re-run is a genuine no-op: nothing local left to find, both markers already agree
  const again = gdd(worktree, ["idea", "migrate-storage"]);
  assert.equal(again.ok, true, JSON.stringify(again));
  assert.equal(again.applied, false);
  assert.equal(again.already_ref_storage, true);
});

// verifies: B-d7f8b63d, B-653a6aac
test("idea migrate-storage refuses a stray idea whose ref already exists with different content, even when the two storage markers already agree", () => {
  const { primary, worktree } = repoWithWorktree();
  gdd(primary, ["init"]);
  gdd(worktree, ["init"]);

  const captured = gdd(worktree, [
    "idea", "capture", "--title", "checkout timeout", "--need", "payment step times out",
  ], { now: "2026-08-14T09:00:00Z" });

  gdd(primary, ["idea", "migrate-storage"]); // ref mode, nothing of the primary's own to move

  // this refusal is only interesting from the already-ref branch (the one
  // that finds a stray idea via a shared marker it never wrote itself); a
  // marker that failed to reach the worktree would instead take the
  // filesystem branch and refuse for an unrelated reason, so pin that the
  // worktree genuinely inherited ref mode before relying on the same error
  // code below to mean it took the branch this test is about
  assert.equal(sharedConfigValue(worktree, "gdd.idea-storage.mode"), "ref");

  // a foreign ref under the same id, with different content -- simulating
  // two worktrees having independently minted the same idea id
  writeEntityFiles(worktree, "origin", `refs/gdd/ideas/${captured.idea_id}`, {
    "idea.json": "{\"conflict\":true}\n",
    "idea.md": "foreign\n",
    "events.jsonl": "",
  }, { base: null, actor: "other", now: "2026-08-14T08:00:00Z", message: "foreign" });

  const result = gdd(worktree, ["idea", "migrate-storage"]);
  assert.equal(result.ok, false, JSON.stringify(result));
  assert.equal(result.code, "idea_ref_conflict");
  assert.equal(existsSync(join(worktree, ".gdd/ideas", captured.idea_id, "idea.json")), true);
});

// verifies: B-c0248737
test("a git failure resolving the shared ref-storage config file is surfaced, not swallowed into filesystem mode", () => {
  const { primary } = repoWithWorktree();
  gdd(primary, ["init"]);
  // a real git failure, not merely an absent key -- an unterminated section header breaks parsing of the whole file
  writeFileSync(join(primary, ".git/config"), "[bad\n", { flag: "a" });

  const result = gdd(primary, ["ideas"]);
  assert.equal(result.ok, false, JSON.stringify(result));
  assert.equal(result.code, "git_command_failed");
});

// verifies: B-c0248737
test("an unreadable repository is surfaced rather than read as absence, and a genuine non-git workspace still is not", () => {
  // git prints the same "not a git repository" text for a workspace that never
  // was one and for a repository it cannot read, so classifying on that text
  // alone made an unreadable .git read as absence: the workspace fell back to
  // filesystem mode and reported zero ideas instead of failing.
  const { primary, worktree } = repoWithWorktree();
  gdd(primary, ["init"]);
  const captured = gdd(primary, [
    "idea", "capture", "--title", "must not vanish", "--need", "an idea that must not silently disappear",
  ], { now: "2026-08-14T09:00:00Z" });
  assert.equal(captured.ok, true, JSON.stringify(captured));
  const migrated = gdd(primary, ["idea", "migrate-storage", "--remote", "origin"]);
  assert.equal(migrated.ok, true, JSON.stringify(migrated));

  // The sibling worktree has no local .gdd/storage.json, so it reads the mode
  // through the shared marker -- the path this classifier decides.
  const healthy = gdd(worktree, ["ideas"]);
  assert.equal(healthy.ok, true, JSON.stringify(healthy));
  assert.equal(healthy.ideas.length, 1, JSON.stringify(healthy));

  // Both unreadable shapes: the object store, and the whole .git directory --
  // the second is the one a HEAD-only check could not see, because it cannot
  // read HEAD either, and so read the repository as absent.
  for (const target of [join(primary, ".git/objects"), join(primary, ".git")]) {
    let unreadable;
    if (process.platform === "win32") {
      unreadable = gdd(worktree, ["ideas"], { env: unreadableEnv(target) });
    } else {
      chmodSync(target, 0o000);
      try {
        unreadable = gdd(worktree, ["ideas"]);
      } finally {
        chmodSync(target, 0o700);
      }
    }
    assert.equal(unreadable.ok, false, `${target}: ${JSON.stringify(unreadable)}`);
    assert.equal(unreadable.code, "git_command_failed", target);
  }

  // The other half of the same sentence: a workspace that genuinely is not a
  // git repository still reads as filesystem mode with nothing surfaced --
  // for every shape git reports that way, not only a bare directory. An
  // EMPTY `.git/` is the one that matters: git calls it not a repository, so
  // reading the mere name `.git` as proof of one turned genuine absence into
  // a failure.
  // Every shape git itself reports as "not a git repository" must fall back,
  // not just a bare directory: git's rule is HEAD, objects/ AND refs/, so a
  // .git holding less than that is absent however much of it exists.
  for (const shape of ["no .git at all", "an empty .git directory",
                       "a .git with only HEAD", "a .git with HEAD and objects but no refs",
                       "a .git whose objects is a regular file", "a .git whose refs is a regular file",
                       "a .git whose HEAD is not a valid headref",
                       "a .git whose commondir names nothing",
                       "a .git file whose gitdir points at nothing",
                       "a .git file whose gitdir points at an incomplete git directory",
                       "an empty .git that is searchable but not listable",
                       "a gitdir pointer with a second line after the path",
                       "a gitdir pointer with a trailing space on the path",
                       "a gitdir pointer with two spaces after the colon",
                       "a commondir with a trailing space on the path",
                       "a HEAD whose raw object name has a leading space",
                       "a HEAD using a vertical tab after ref:",
                       "a HEAD using a form feed after ref:",
                       "a HEAD using a non-breaking space after ref:",
                       "a HEAD symlinked to a file holding a valid object name",
                       "a HEAD symlinked to nothing",
                       "a HEAD that is a directory"]) {
    const plain = fixtureDir("gdd-nongit-");
    try {
      if (shape !== "no .git at all") mkdirSync(join(plain, ".git"), { recursive: true });
      if (shape === "a .git with only HEAD") writeFileSync(join(plain, ".git/HEAD"), "ref: refs/heads/main\n");
      if (shape === "a .git with HEAD and objects but no refs") {
        writeFileSync(join(plain, ".git/HEAD"), "ref: refs/heads/main\n");
        mkdirSync(join(plain, ".git/objects"), { recursive: true });
      }
      // git's rule is access(X_OK) on objects/ and refs/, so a regular FILE
      // by either name is a workspace git rejects, not a repository.
      if (shape === "a .git whose objects is a regular file") {
        writeFileSync(join(plain, ".git/HEAD"), "ref: refs/heads/main\n");
        mkdirSync(join(plain, ".git/refs"), { recursive: true });
        writeFileSync(join(plain, ".git/objects"), "not a directory\n");
      }
      if (shape === "a .git whose refs is a regular file") {
        writeFileSync(join(plain, ".git/HEAD"), "ref: refs/heads/main\n");
        mkdirSync(join(plain, ".git/objects"), { recursive: true });
        writeFileSync(join(plain, ".git/refs"), "not a directory\n");
      }
      // validate_headref: a symref into refs/, or a raw object name.
      // git resolves commondir and still requires objects/ and refs/ beside
      // it; the pointer existing proves nothing.
      if (shape === "a .git whose commondir names nothing") {
        writeFileSync(join(plain, ".git/HEAD"), "ref: refs/heads/main\n");
        writeFileSync(join(plain, ".git/commondir"), "no-such-dir\n");
      }
      // git's read_gitfile resolves the pointer and still requires a git
      // directory at the other end; a pointer to nothing is absence.
      // git needs only X_OK on .git, not R_OK: searchable-but-unlistable is
      // still a workspace git calls not a repository.
      /**
       * git's read_gitfile takes THE REST OF THE FILE after `gitdir: `, with
       * only trailing CR/LF removed -- so each of these names a path git
       * cannot find, and git calls the workspace not a repository. Reading
       * just the tidy first line was more forgiving than git and called them
       * repositories. The target below is real; only the pointer is off.
       */
      // git strips only trailing CR/LF from these one-line files, so a
      // trailing space is part of the path and a leading space is part of
      // the object name -- trim() was more forgiving than git in both.
      if (shape === "a commondir with a trailing space on the path") {
        writeFileSync(join(plain, ".git/HEAD"), "ref: refs/heads/main\n");
        const common = join(plain, "common");
        mkdirSync(join(common, "objects"), { recursive: true });
        mkdirSync(join(common, "refs"), { recursive: true });
        writeFileSync(join(common, "HEAD"), "ref: refs/heads/main\n");
        writeFileSync(join(plain, ".git/commondir"), `${common}  \n`);
      }
      /**
       * git's validate_headref skips whitespace with its own isspace --
       * space, tab, LF, CR -- and JavaScript's \s is wider. Measured against
       * this machine's git: tab IS a repository, these three are NOT.
       */
      /**
       * git lstats HEAD and validates the LINK TEXT of a symlink, accepting it
       * only when it starts with `refs/` -- it does not follow the link and
       * read the target. Measured against this machine's git: a HEAD
       * symlinked to a file holding a valid object name is NOT a repository,
       * while one symlinked to refs/heads/main is.
       */
      // git's validate_headref requires a regular file; a directory named HEAD
      // is a workspace git calls not a repository, not one it cannot read.
      if (shape === "a HEAD that is a directory") {
        mkdirSync(join(plain, ".git/objects"), { recursive: true });
        mkdirSync(join(plain, ".git/refs"), { recursive: true });
        mkdirSync(join(plain, ".git/HEAD"), { recursive: true });
      }
      if (shape.startsWith("a HEAD symlinked")) {
        mkdirSync(join(plain, ".git/objects"), { recursive: true });
        mkdirSync(join(plain, ".git/refs/heads"), { recursive: true });
        if (process.platform === "win32") {
          const targetDir = join(plain, ".git/target");
          mkdirSync(targetDir, { recursive: true });
          symlinkSync(targetDir, join(plain, ".git/HEAD"), "junction");
          if (shape.endsWith("nothing")) rmSync(targetDir, { recursive: true, force: true });
        } else if (shape.endsWith("nothing")) {
          symlinkSync("no-such-file", join(plain, ".git/HEAD"));
        } else {
          writeFileSync(join(plain, ".git/target"), "0123456789abcdef0123456789abcdef01234567\n");
          symlinkSync("target", join(plain, ".git/HEAD"));
        }
      }
      if (shape.startsWith("a HEAD using")) {
        mkdirSync(join(plain, ".git/objects"), { recursive: true });
        mkdirSync(join(plain, ".git/refs"), { recursive: true });
        const gap = shape.includes("vertical tab") ? "\v" : shape.includes("form feed") ? "\f" : "\u00a0";
        writeFileSync(join(plain, ".git/HEAD"), `ref:${gap}refs/heads/main\n`);
      }
      if (shape === "a HEAD whose raw object name has a leading space") {
        mkdirSync(join(plain, ".git/objects"), { recursive: true });
        mkdirSync(join(plain, ".git/refs"), { recursive: true });
        writeFileSync(join(plain, ".git/HEAD"), " 0123456789abcdef0123456789abcdef01234567\n");
      }
      if (shape.startsWith("a gitdir pointer")) {
        rmSync(join(plain, ".git"), { recursive: true, force: true });
        const real = join(plain, "realgit");
        mkdirSync(join(real, "objects"), { recursive: true });
        mkdirSync(join(real, "refs"), { recursive: true });
        writeFileSync(join(real, "HEAD"), "ref: refs/heads/main\n");
        const pointer = shape.endsWith("second line after the path") ? `gitdir: ${real}\nextra\n`
          : shape.endsWith("trailing space on the path") ? `gitdir: ${real}  \n`
          : `gitdir:  ${real}\n`;
        writeFileSync(join(plain, ".git"), pointer);
      }
      if (shape === "an empty .git that is searchable but not listable") {
        chmodSync(join(plain, ".git"), 0o111);
      }
      if (shape === "a .git file whose gitdir points at nothing") {
        rmSync(join(plain, ".git"), { recursive: true, force: true });
        writeFileSync(join(plain, ".git"), "gitdir: /no-such-gdd-target\n");
      }
      if (shape === "a .git file whose gitdir points at an incomplete git directory") {
        rmSync(join(plain, ".git"), { recursive: true, force: true });
        const target = join(plain, "elsewhere");
        mkdirSync(target, { recursive: true });
        writeFileSync(join(target, "HEAD"), "ref: refs/heads/main\n");
        writeFileSync(join(plain, ".git"), `gitdir: ${target}\n`);
      }
      if (shape === "a .git whose HEAD is not a valid headref") {
        mkdirSync(join(plain, ".git/objects"), { recursive: true });
        mkdirSync(join(plain, ".git/refs"), { recursive: true });
        writeFileSync(join(plain, ".git/HEAD"), "garbage\n");
      }
      gdd(plain, ["init"]);
      const listed = gdd(plain, ["ideas"]);
      assert.equal(listed.ok, true, `${shape}: ${JSON.stringify(listed)}`);
      assert.deepEqual(listed.ideas, [], shape);
    } finally {
      if (existsSync(join(plain, ".git"))) { try { chmodSync(join(plain, ".git"), 0o755); } catch { /* a .git file */ } }
      rmSync(plain, { recursive: true, force: true });
    }
  }

  // A `.git` file carrying garbage instead of a `gitdir:` pointer keeps
  // surfacing, unchanged by this goal: git answers `invalid gitfile format`,
  // which never matched the absence text, so it failed before this change too.
  // SC-0002 asks that genuine absence read as it does today, not that every
  // broken shape fall silent.
  const badPointer = fixtureDir("gdd-badgitfile-");
  try {
    writeFileSync(join(badPointer, ".git"), "not a pointer\n");
    gdd(badPointer, ["init"]);
    const listed = gdd(badPointer, ["ideas"]);
    assert.equal(listed.ok, false, JSON.stringify(listed));
    assert.equal(listed.code, "git_command_failed");
  } finally {
    rmSync(badPointer, { recursive: true, force: true });
  }
});

// verifies: B-c0248737
test("an unreadable primary checkout surfaces too, not only a worktree whose .git is a gitdir file", () => {
  // The worktree test above short-circuits on the `gitdir:` pointer and never
  // reaches the directory-shaped .git path, where implementing git's boolean
  // is_git_directory rule made an unreadable objects/ read as absence -- this
  // goal's original bug, one shape over.
  const { primary } = repoWithWorktree();
  gdd(primary, ["init"]);
  writeSharedConfigValue(primary, "gdd.idea-storage.mode", "ref");
  rmSync(join(primary, ".gdd/storage.json"), { force: true });
  assert.equal(gdd(primary, ["ideas"]).ok, true);

  // A corrupt HEAD beside an unreadable objects/ must still surface. git stops
  // at the first failure because it only answers "repository or not"; stopping
  // there answered ABSENT on the HEAD alone and never asked the part that was
  // merely unreadable.
  const head = join(primary, ".git/HEAD");
  const savedHead = readFileSync(head, "utf8");
  for (const broken of ["garbage\n", null]) {
    if (broken === null) rmSync(head, { force: true });
    else writeFileSync(head, broken);
    const objectsDir = join(primary, ".git/objects");
    let listed;
    try {
      if (process.platform === "win32") {
        listed = gdd(primary, ["ideas"], { env: unreadableEnv(objectsDir) });
      } else {
        chmodSync(objectsDir, 0o000);
        listed = gdd(primary, ["ideas"]);
      }
      assert.equal(listed.ok, false, `HEAD ${broken === null ? "missing" : "garbage"}: ${JSON.stringify(listed)}`);
      assert.equal(listed.code, "git_command_failed");
    } finally {
      if (process.platform !== "win32") chmodSync(objectsDir, 0o700);
      writeFileSync(head, savedHead);
    }
  }

  // `commondir` must not short-circuit either. An empty one means "this
  // directory" (resolve(dir, "") is dir), and one naming a missing path must
  // not stop the LOCAL store from being asked -- both answered absence
  // without ever reaching an unreadable objects/.
  for (const pointer of ["\n", "no-such-dir\n"]) {
    writeFileSync(join(primary, ".git/commondir"), pointer);
    const objectsDir = join(primary, ".git/objects");
    let listed;
    try {
      if (process.platform === "win32") {
        listed = gdd(primary, ["ideas"], { env: unreadableEnv(objectsDir) });
      } else {
        chmodSync(objectsDir, 0o000);
        listed = gdd(primary, ["ideas"]);
      }
      assert.equal(listed.ok, false, `commondir ${JSON.stringify(pointer)}: ${JSON.stringify(listed)}`);
      assert.equal(listed.code, "git_command_failed");
    } finally {
      if (process.platform !== "win32") chmodSync(objectsDir, 0o700);
      rmSync(join(primary, ".git/commondir"), { force: true });
    }
  }

  for (const part of ["objects", "refs", ""]) {
    const target = part ? join(primary, ".git", part) : join(primary, ".git");
    let listed;
    try {
      if (process.platform === "win32") {
        listed = gdd(primary, ["ideas"], { env: unreadableEnv(target) });
      } else {
        chmodSync(target, 0o000);
        listed = gdd(primary, ["ideas"]);
      }
      assert.equal(listed.ok, false, `${target}: ${JSON.stringify(listed)}`);
      assert.equal(listed.code, "git_command_failed", target);
    } finally {
      if (process.platform !== "win32") chmodSync(target, part ? 0o700 : 0o755);
    }
  }
});

// verifies: B-c0248737
test("a denial that is not EACCES is still a repository we cannot read, not an absent one", () => {
  // Absence must be positively determined. Naming EACCES alone was an
  // enumeration where a rule belongs: a sandbox that denies with EPERM would
  // have had an unreadable repository read as absence and report zero ideas.
  // The denial is injected because a filesystem that answers EPERM for stat
  // cannot be created portably in a test.
  const { primary } = repoWithWorktree();
  gdd(primary, ["init"]);
  writeSharedConfigValue(primary, "gdd.idea-storage.mode", "ref");
  writeSharedConfigValue(primary, "gdd.idea-storage.remote", "no-such-gdd-remote");
  rmSync(join(primary, ".gdd/storage.json"), { force: true });

  const inject = (code) => "data:text/javascript," + encodeURIComponent(`
    import fs from "node:fs";
    import cp from "node:child_process";
    import { syncBuiltinESMExports } from "node:module";
    const realStat = fs.statSync;
    fs.statSync = (p, ...rest) => {
      if (String(p).replace(/\\\\/g, "/").endsWith("/.git/objects")) { const e = new Error("denied"); e.code = ${JSON.stringify(code)}; throw e; }
      return realStat(p, ...rest);
    };
    const realExec = cp.execFileSync;
    cp.execFileSync = (file, args, opts) => {
      if (/(?:^|[\\\\/])git(?:\\.exe)?$/i.test(String(file)) && args[0] === "rev-parse") {
        const e = new Error("failed"); e.stderr = "fatal: not a git repository"; e.status = 128; throw e;
      }
      return realExec(file, args, opts);
    };
    syncBuiltinESMExports();
  `);

  // The filesystem REFUSING to answer is a repository we cannot read.
  for (const code of ["EACCES", "EPERM", "EIO"]) {
    const result = spawnSync(process.execPath, [
      `--import=${inject(code)}`, controller,
      "--workspace", primary, "--actor", "tester", "ideas",
    ], { encoding: "utf8" });
    const parsed = JSON.parse(result.stdout);
    assert.equal(parsed.ok, false, `${code}: ${result.stdout}`);
    assert.equal(parsed.code, "git_command_failed", code);
  }

  // The filesystem ANSWERING that what git needs is not there is absence, and
  // must still fall back: nothing at the path, a non-directory in the path, or
  // a directory where a file is required.
  for (const code of ["ENOENT", "ENOTDIR", "EISDIR"]) {
    const missing = spawnSync(process.execPath, [
      `--import=${inject(code)}`, controller,
      "--workspace", primary, "--actor", "tester", "ideas",
    ], { encoding: "utf8" });
    const fellBack = JSON.parse(missing.stdout);
    assert.equal(fellBack.ok, true, `${code}: ${missing.stdout}`);
    assert.deepEqual(fellBack.ideas, [], code);
  }
});

// verifies: B-53499658
test("a shared-marker remote that begins with - is refused before git runs", () => {
  const { primary } = repoWithWorktree();
  gdd(primary, ["init"]);
  writeSharedConfigValue(primary, "gdd.idea-storage.mode", "ref");
  writeSharedConfigValue(primary, "gdd.idea-storage.remote", "--upload-pack=touch /tmp/pwned;");

  const result = gdd(primary, ["ideas"]);
  assert.equal(result.ok, false, JSON.stringify(result));
  assert.equal(result.code, "invalid_remote");
});

// verifies: B-2456bbff
test("idea migrate-storage refuses an unsafe remote for the shared marker even with no idea to move", () => {
  const { primary } = repoWithWorktree();
  gdd(primary, ["init"]);

  const result = gdd(primary, ["idea", "migrate-storage", "--remote=--upload-pack=true"]);
  assert.equal(result.ok, false, JSON.stringify(result));
  assert.equal(result.code, "invalid_remote");
  assert.equal(existsSync(join(primary, ".gdd/storage.json")), false);
});

// verifies: B-d7f8b63d
test("idea migrate-storage refuses a conflicting existing ref and keeps the local copy", () => {
  const { a } = twoClones();
  gdd(a, ["init"]);
  const captured = gdd(a, [
    "idea", "capture", "--title", "onboarding drop-off", "--need", "credentials step drop-off",
  ], { now: "2026-08-14T09:00:00Z" });
  writeEntityFiles(a, "origin", `refs/gdd/ideas/${captured.idea_id}`, {
    "idea.json": "{\"conflict\":true}\n",
    "idea.md": "foreign\n",
    "events.jsonl": "",
  }, { base: null, actor: "other", now: "2026-08-14T08:00:00Z", message: "foreign" });

  const result = gdd(a, ["idea", "migrate-storage"]);
  assert.equal(result.ok, false, JSON.stringify(result));
  assert.equal(result.code, "idea_ref_conflict");
  assert.equal(existsSync(join(a, ".gdd/ideas", captured.idea_id, "idea.json")), true);
  assert.equal(existsSync(join(a, ".gdd/storage.json")), false);
});

// verifies: B-2456bbff
test("a remote that begins with - is refused before git runs", () => {
  assert.throws(
    () => assertSafeRemote("--upload-pack=touch /tmp/pwned;"),
    (error) => error.code === "invalid_remote",
  );
  const { a } = twoClones();
  assert.throws(
    () => writeEntityFiles(a, "--upload-pack=true", "refs/gdd/ideas/IDEA-X", { "idea.json": "{}\n" }, {
      base: null, actor: "a", now: "2026-08-14T09:00:00Z", message: "x",
    }),
    (error) => error.code === "invalid_remote",
  );
  assert.throws(
    () => listRefs(a, "--upload-pack=true", "refs/gdd/ideas/"),
    (error) => error.code === "invalid_remote",
  );
});

// verifies: B-2456bbff
test("git invocations pin the C locale", () => {
  assert.equal(gitProcessEnv().LC_ALL, "C");
  assert.equal(gitProcessEnv().LANG, "C");
  assert.equal(gitProcessEnv().LANGUAGE, "C");
  assert.equal(gitProcessEnv({ GIT_INDEX_FILE: "/tmp/index" }).GIT_INDEX_FILE, "/tmp/index");
});

// verifies: B-03a81eed, B-eb54d7c0
test("idea migrate-storage skips an idea whose ref already holds the same files", () => {
  const { a } = twoClones();
  gdd(a, ["init"]);
  const captured = gdd(a, [
    "idea", "capture", "--title", "onboarding drop-off", "--need", "credentials step drop-off",
  ], { now: "2026-08-14T09:00:00Z" });
  migrateIdeaToRef(a, captured.idea_id, "origin", { actor: "tester", now: "2026-08-14T09:01:00Z" });

  const result = gdd(a, ["idea", "migrate-storage"]);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(result.already, [captured.idea_id]);
  // this idea's ref already existed with matching content -- nothing about
  // it is written, only its working-tree copy goes away, so `changes` must
  // not claim a `+ref` for it
  assert.ok(
    !result.changes.some((line) => line.startsWith(`+ref refs/gdd/ideas/${captured.idea_id}`)),
    JSON.stringify(result.changes),
  );
  assert.ok(
    result.changes.some((line) => line.startsWith(`-.gdd/ideas/${captured.idea_id}`)),
    JSON.stringify(result.changes),
  );
  assert.equal(existsSync(join(a, ".gdd/ideas", captured.idea_id)), false);
  assert.deepEqual(JSON.parse(readFileSync(join(a, ".gdd/storage.json"), "utf8")), { mode: "ref", remote: "origin" });
});

// verifies: B-03a81eed, B-d7f8b63d
test("pre-readable stored idea files remain matching through both migration branches", () => {
  const fixture = fileURLToPath(new URL("./fixtures/pre-readable-idea.json", import.meta.url));
  const { files } = JSON.parse(readFileSync(fixture, "utf8"));
  const id = JSON.parse(files["idea.json"]).id;
  assert.match(files["idea.md"], /\*\*Q-0001\*\* — Which reader needs the report\?/);
  for (const inherited of [false, true]) {
    const { a } = twoClones();
    gdd(a, ["init"]);
    const local = join(a, ".gdd/ideas", id);
    mkdirSync(local, { recursive: true });
    for (const [name, content] of Object.entries(files)) writeFileSync(join(local, name), content);
    const ref = `refs/gdd/ideas/${id}`;
    const commit = writeEntityFiles(a, "origin", ref, files, { base: null, actor: "tester", now: "2026-10-10T01:00:00Z", message: "pre-upgrade files" });
    if (inherited) writeSharedStorageMarker(a, "origin");
    const dry = gdd(a, ["idea", "migrate-storage", "--dry-run"]);
    assert.equal(dry.ok, true, JSON.stringify(dry));
    assert.deepEqual(dry.already, [id]);
    assert.deepEqual(dry.pending, []);
    assert.deepEqual(ideaFilesFromWorkspace(a, id), files);
    const applied = gdd(a, ["idea", "migrate-storage"]);
    assert.equal(applied.ok, true, JSON.stringify(applied));
    assert.deepEqual(applied.already, [id]);
    assert.equal(existsSync(local), false);
    assert.deepEqual(readEntityFiles(a, "origin", ref), { commit, files });
    assert.equal(gdd(a, ["idea", "migrate-storage"]).already_ref_storage, true);
    const refined = gdd(a, ["idea", "refine", "--idea", id, "--title", "A readable update"]);
    assert.equal(refined.ok, true, JSON.stringify(refined));
    const updated = readEntityFiles(a, "origin", ref).files;
    assert.match(updated["idea.md"], /Which reader needs the report\? \(Q-0001\)/);
    assert.ok(updated["events.jsonl"].startsWith(files["events.jsonl"]));
  }
});

// verifies: B-d7f8b63d
test("stored snapshot, history and document differences remain migration conflicts", () => {
  const fixture = fileURLToPath(new URL("./fixtures/pre-readable-idea.json", import.meta.url));
  const { files } = JSON.parse(readFileSync(fixture, "utf8"));
  const id = JSON.parse(files["idea.json"]).id;
  for (const inherited of [false, true]) {
    for (const name of ["idea.json", "idea.md", "events.jsonl", "extra.txt"]) {
      const { a } = twoClones();
      gdd(a, ["init"]);
      const local = join(a, ".gdd/ideas", id);
      mkdirSync(local, { recursive: true });
      for (const [key, content] of Object.entries(files)) writeFileSync(join(local, key), content);
      // Even formatting-only JSON/history changes are exact stored-file conflicts.
      const conflicting = { ...files, [name]: name === "extra.txt" ? "unexpected\n" : files[name] + "\n" };
      const ref = `refs/gdd/ideas/${id}`;
      const commit = writeEntityFiles(a, "origin", ref, conflicting, { base: null, actor: "tester", now: "2026-10-10T01:00:00Z", message: "conflict control" });
      if (inherited) writeSharedStorageMarker(a, "origin");
      for (const flags of [["--dry-run"], []]) {
        const result = gdd(a, ["idea", "migrate-storage", ...flags]);
        assert.equal(result.code, "idea_ref_conflict", JSON.stringify(result));
        assert.deepEqual(result.details.conflicts, [id]);
        assert.deepEqual(ideaFilesFromWorkspace(a, id), files);
        assert.equal(existsSync(join(a, ".gdd/storage.json")), false);
        assert.deepEqual(readEntityFiles(a, "origin", ref), { commit, files: conflicting });
      }
    }
  }
});

// verifies: B-03a81eed, B-d7f8b63d
test("migration preserves stored files on a new ref without parsing away malformed history", () => {
  const { a } = twoClones();
  gdd(a, ["init"]);
  const captured = gdd(a, ["idea", "capture", "--title", "stored bytes", "--need", "keep exact bytes"]);
  const id = captured.idea_id;
  const local = join(a, ".gdd/ideas", id);
  const snapshot = readFileSync(join(local, "idea.json"), "utf8");
  writeFileSync(join(local, "idea.json"), JSON.stringify(JSON.parse(snapshot)) + "\n");
  const history = readFileSync(join(local, "events.jsonl"), "utf8") + "unrecognized history line\n";
  writeFileSync(join(local, "events.jsonl"), history);
  writeFileSync(join(local, "idea.md"), "Stored document from an earlier renderer.\n");
  const expected = Object.fromEntries(["idea.json", "idea.md", "events.jsonl"].map(name => [name, readFileSync(join(local, name), "utf8")]));
  migrateIdeaToRef(a, id, "origin", { actor: "tester", now: "2026-10-10T01:00:00Z" });
  assert.deepEqual(readEntityFiles(a, "origin", `refs/gdd/ideas/${id}`).files, expected);
  // A malformed local line cannot be dropped to manufacture a matching history.
  writeFileSync(join(local, "events.jsonl"), history + "another unrecognized line\n");
  assert.equal(gdd(a, ["idea", "migrate-storage"]).code, "idea_ref_conflict");
  assert.equal(readFileSync(join(local, "events.jsonl"), "utf8"), history + "another unrecognized line\n");
});

// verifies: B-03a81eed, B-d7f8b63d
test("migration reader retains absent/empty equivalence and surfaces unreadable files", () => {
  const { a } = twoClones();
  gdd(a, ["init"]);
  const captured = gdd(a, ["idea", "capture", "--title", "partial files", "--need", "never invent stored files"]);
  const id = captured.idea_id;
  const local = join(a, ".gdd/ideas", id);
  for (const name of ["idea.md", "events.jsonl"]) rmSync(join(local, name));
  const files = { "idea.json": readFileSync(join(local, "idea.json"), "utf8") };
  assert.deepEqual(ideaFilesFromWorkspace(a, id), files);
  assert.equal(sameIdeaFiles(files, { ...files, "idea.md": "", "events.jsonl": "" }), true);
  assert.equal(sameIdeaFiles(files, { ...files, "idea.md": "nonempty" }), false);
  migrateIdeaToRef(a, id, "origin", { actor: "tester", now: "2026-10-10T01:00:00Z" });
  assert.deepEqual(readEntityFiles(a, "origin", `refs/gdd/ideas/${id}`).files, files);
  assert.deepEqual(gdd(a, ["idea", "migrate-storage", "--dry-run"]).already, [id]);
  for (const name of ["idea.md", "events.jsonl"]) {
    mkdirSync(join(local, name));
    assert.throws(() => ideaFilesFromWorkspace(a, id), error => error.code === "unreadable_state" && error.details.path === join(local, name));
    rmSync(join(local, name), { recursive: true });
  }
  writeFileSync(join(local, "idea.json"), "{unrecognized");
  assert.throws(() => ideaFilesFromWorkspace(a, id), error => error.code === "unreadable_state");
  rmSync(join(local, "idea.json"));
  assert.throws(() => ideaFilesFromWorkspace(a, id), error => error.code === "unknown_idea");
});

// verifies: B-e8c3f11b
test("a rejected push restores the local ref to the base", () => {
  const { a, remote } = twoClones();
  const ref = "refs/gdd/ideas/IDEA-X";
  const first = writeEntityFiles(a, "origin", ref, { "idea.json": '{"n":1}\n' }, {
    base: null, actor: "a", now: "2026-08-14T09:00:00Z", message: "capture",
  });

  const hook = join(remote, "hooks/pre-receive");
  writeFileSync(hook, "#!/bin/sh\necho rejected-by-test >&2\nexit 1\n");
  chmodSync(hook, 0o755);

  assert.throws(
    () => writeEntityFiles(a, "origin", ref, { "idea.json": '{"n":2}\n' }, {
      base: first, actor: "a", now: "2026-08-14T09:01:00Z", message: "refine",
    }),
    (error) => error.code === "ref_push_failed",
  );
  const local = execFileSync("git", ["rev-parse", "--verify", "--quiet", ref], { cwd: a, encoding: "utf8" }).trim();
  assert.equal(local, first);

  const fresh = twoClones();
  writeFileSync(join(fresh.remote, "hooks/pre-receive"), "#!/bin/sh\nexit 1\n");
  chmodSync(join(fresh.remote, "hooks/pre-receive"), 0o755);
  assert.throws(
    () => writeEntityFiles(fresh.a, "origin", ref, { "idea.json": '{"n":1}\n' }, {
      base: null, actor: "a", now: "2026-08-14T09:00:00Z", message: "capture",
    }),
    (error) => error.code === "ref_push_failed",
  );
  const missing = spawnSync("git", ["rev-parse", "--verify", "--quiet", ref], { cwd: fresh.a, encoding: "utf8" });
  assert.notEqual(missing.status, 0);
});

// verifies: B-53499658
test("readSharedConfig returns null for a genuinely unset key, without going through the whole CLI", () => {
  const { primary } = repoWithWorktree();
  assert.equal(readSharedConfig(primary, "gdd.idea-storage.__totally_unset__"), null);
});

// verifies: B-661e24d4, B-53499658
test("Git command values preserve path suffix bytes and never select the trimmed sibling", () => {
  const root = fixtureDir("gdd-output-path-");
  const workspace = join(root, "work");
  mkdirSync(workspace);
  const original = process.env.GIT_DIR;
  try {
    if (process.platform === "win32") {
      // Win32 strips trailing spaces and forbids control characters in directory names,
      // so test "" on disk and exercise suffix preservation for [" ", "\r", "\n", "\r\n", "\n\n"] via git stdout.
      const common = join(root, "meta");
      execFileSync("git", ["init", "--quiet", "--bare", common], { stdio: "pipe" });
      process.env.GIT_DIR = common;
      assert.equal(gitCommonDir(workspace), common);
      writeSharedConfig(workspace, "gdd.idea-storage.mode", "mode");
      assert.equal(readSharedConfig(workspace, "gdd.idea-storage.mode"), "mode");
      const configured = gdd(workspace, ["certify", "configure", "--scope", "repository", "--approved-by", "Disposable fixture authority"]);
      assert.equal(configured.ok, true, JSON.stringify(configured));
      assert.equal(existsSync(join(common, "gdd/certification.json")), true);
      for (const suffix of [" ", "\r", "\n", "\r\n", "\n\n"]) {
        const suffixed = join(root, `meta${suffix}`);
        const outDirB64 = Buffer.from(`${suffixed}\n`, "utf8").toString("base64");
        const outCfgB64 = Buffer.from(`mode${suffix}\0`, "utf8").toString("base64");
        const restore = withFakeGit(() => [
          `if [ "$1" = "rev-parse" ]; then ${JSON.stringify(process.execPath)} -e "process.stdout.write(Buffer.from('${outDirB64}','base64'))"; exit 0; fi`,
          `if [ "$1" = "config" ]; then ${JSON.stringify(process.execPath)} -e "process.stdout.write(Buffer.from('${outCfgB64}','base64'))"; exit 0; fi`,
        ].join("\n"));
        try {
          assert.equal(gitCommonDir(workspace), suffixed);
          assert.equal(readSharedConfig(workspace, "gdd.idea-storage.mode"), `mode${suffix}`);
        } finally { restore(); }
      }
    } else {
      for (const suffix of ["", " ", "\r", "\n", "\r\n", "\n\n"]) {
        const common = join(root, `meta${suffix}`);
        execFileSync("git", ["init", "--quiet", "--bare", common], { stdio: "pipe" });
        process.env.GIT_DIR = common;
        assert.equal(execFileSync("git", ["rev-parse", "--git-common-dir"], { cwd: workspace, encoding: "utf8" }), `${common}\n`);
        assert.equal(gitCommonDir(workspace), common);
        writeSharedConfig(workspace, "gdd.idea-storage.mode", `mode${suffix}`);
        assert.equal(readSharedConfig(workspace, "gdd.idea-storage.mode"), `mode${suffix}`);
        const configured = gdd(workspace, ["certify", "configure", "--scope", "repository", "--approved-by", "Disposable fixture authority"]);
        assert.equal(configured.ok, true, JSON.stringify(configured));
        assert.equal(existsSync(join(common, "gdd/certification.json")), true);
      }
      // meta and meta\n are separate repositories with distinct markers.
      process.env.GIT_DIR = join(root, "meta\n");
      assert.equal(readSharedConfig(workspace, "gdd.idea-storage.mode"), "mode\n");
      process.env.GIT_DIR = join(root, "meta");
      assert.equal(readSharedConfig(workspace, "gdd.idea-storage.mode"), "mode");
    }
  } finally {
    if (original === undefined) delete process.env.GIT_DIR;
    else process.env.GIT_DIR = original;
    rmSync(root, { recursive: true, force: true });
  }
});

// verifies: B-53499658
test("Git command values preserve shared config whitespace from both linked worktrees", () => {
  const { primary, worktree } = repoWithWorktree();
  execFileSync("git", ["-C", primary, "config", "extensions.worktreeConfig", "true"], { stdio: "pipe" });
  execFileSync("git", ["-C", worktree, "config", "--worktree", "gdd.idea-storage.mode", "ref"], { stdio: "pipe" });
  for (const value of ["", "ref", "ref ", "ref\r", "ref\n", "ref\r\n", "ref\n\n", " ref\n \t"]) {
    writeSharedConfig(worktree, "gdd.idea-storage.mode", value);
    for (const workspace of [primary, worktree]) {
      assert.equal(readSharedConfig(workspace, "gdd.idea-storage.mode"), value);
      assert.equal(storageConfig(workspace).mode, value === "ref" ? "ref" : "filesystem");
    }
  }
});

// verifies: B-661e24d4, B-53499658
test("Git command values refuse malformed successful output instead of choosing a path or marker", () => {
  const { primary } = repoWithWorktree();
  for (const output of ["", "meta", "\n", "meta\\000extra\n"]) {
    const restore = withFakeGit(() => `if [ "$1" = "rev-parse" ]; then printf '${output}'; exit 0; fi`);
    try {
      assert.throws(() => gitCommonDir(primary), (error) => error.code === "git_command_failed");
    } finally { restore(); }
  }
  for (const output of ["", "ref", "ref\n", "ref\\000extra\\000"]) {
    const restore = withFakeGit(() => `if [ "$1" = "config" ]; then printf '${output}'; exit 0; fi`);
    try {
      assert.throws(() => readSharedConfig(primary, "gdd.idea-storage.mode"), (error) => error.code === "git_command_failed");
    } finally { restore(); }
  }
});

// verifies: B-c0248737
test("Git control files still strip every trailing CR/LF when classifying a failed command", () => {
  const { primary, worktree } = repoWithWorktree();
  const expectedCommon = gitCommonDir(worktree);
  const pointer = readFileSync(join(worktree, ".git"), "utf8").trimEnd().slice("gitdir: ".length);
  const commonFile = join(pointer, "commondir");
  const common = readFileSync(commonFile, "utf8").trimEnd();
  const head = join(pointer, "HEAD");
  const oid = execFileSync("git", ["-C", primary, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  for (const suffix of ["\n", "\r\n", "\r\n\n\r"]) {
    if (process.platform === "win32") execFileSync("attrib", ["-H", "-R", join(worktree, ".git")]);
    writeFileSync(join(worktree, ".git"), `gitdir: ${pointer}${suffix}`);
    writeFileSync(commonFile, `${common}${suffix}`);
    writeFileSync(head, `${oid}${suffix}`);
    assert.equal(gitCommonDir(worktree), expectedCommon, "actual Git recognizes these control files");
    const restore = withFakeGit(() => 'if [ "$1" = "rev-parse" ]; then echo "fatal: not a git repository" >&2; exit 128; fi');
    try {
      assert.throws(() => gitCommonDir(worktree), (error) => error.code === "git_command_failed", "the layout classifier also recognizes the repository, rather than returning absence");
    } finally { restore(); }
  }
});

// verifies: B-53499658
test("readSharedConfig surfaces a real failure at its own --get call, not only at resolving the shared config file", () => {
  const { primary } = repoWithWorktree();
  const key = "gdd.idea-storage.__forced_failure__";
  // `sharedConfigFile`'s own `rev-parse` has no way to fail here (this is an
  // ordinary, valid repo) while `git config --file ... --get` still can, so
  // this pins readSharedConfig's own `fail(...)` on a non-1 exit status
  // (refstore.mjs) separately from the resolve-the-file failure the test
  // above exercises -- the gap FIND-0004 named.
  const restore = withFakeGit(() => `
if [ "$1" = "config" ]; then
  for a in "$@"; do
    if [ "$a" = "${key}" ]; then
      echo "fatal: forced failure for test" >&2
      exit 3
    fi
  done
fi`);
  try {
    assert.throws(
      () => readSharedConfig(primary, key),
      (error) => error.code === "git_command_failed",
    );
  } finally {
    restore();
  }
});

// verifies: B-2456bbff
test("git invocations actually receive the pinned C locale at the call site, not merely from gitProcessEnv() in isolation", () => {
  const { primary } = repoWithWorktree();
  const key = "gdd.idea-storage.__locale_probe__";
  const restore = withFakeGit(() => `
if [ "$1" = "config" ]; then
  for a in "$@"; do
    if [ "$a" = "${key}" ]; then
      if [ "$LC_ALL" = "C" ] && [ "$LANG" = "C" ] && [ "$LANGUAGE" = "C" ]; then
        exit 1
      fi
      echo "fatal: locale not pinned at the call site" >&2
      exit 9
    fi
  done
fi`);
  // Deliberately set the parent process's own locale away from C first, so
  // this only passes if runGit's gitProcessEnv() override actually reaches
  // the child process -- not merely because this machine's own environment
  // already happened to be C.
  const original = { LANG: process.env.LANG, LC_ALL: process.env.LC_ALL, LANGUAGE: process.env.LANGUAGE };
  process.env.LANG = "en_US.UTF-8";
  process.env.LC_ALL = "en_US.UTF-8";
  process.env.LANGUAGE = "en_US.UTF-8";
  try {
    // Returns null (the wrapper's exit-1 branch, meaning it saw "C") only if
    // the pinned locale actually reached this call; any other outcome means
    // it did not.
    assert.equal(readSharedConfig(primary, key), null);
  } finally {
    restore();
    for (const [name, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

// verifies: B-53499658
test("sharedStorageConfig's own assertSafeRemote refuses an unsafe shared-marker remote even when no git ref command ever runs", () => {
  const { primary } = repoWithWorktree();
  gdd(primary, ["init"]);
  writeSharedConfigValue(primary, "gdd.idea-storage.mode", "ref");
  writeSharedConfigValue(primary, "gdd.idea-storage.remote", "--upload-pack=touch /tmp/pwned;");

  // `render` only ever asks storageConfig for its .mode and skips its ideas
  // loop entirely once that is "ref" (gdd.mjs) -- it never calls listRefs or
  // fetchRef, so the only place this can be refused is sharedStorageConfig's
  // own guard on the remote it just read (ideastore.mjs), not the backstop
  // inside listRefs that a plain `ideas` read would also hit.
  const result = gdd(primary, ["render"]);
  assert.equal(result.ok, false, JSON.stringify(result));
  assert.equal(result.code, "invalid_remote");
});

// verifies: B-2456bbff
test("writeSharedStorageMarker itself refuses an unsafe remote, not only its callers' own guards", () => {
  assert.throws(
    () => writeSharedStorageMarker("/does/not/matter", "--upload-pack=touch /tmp/pwned;"),
    (error) => error.code === "invalid_remote",
  );
});

// verifies: B-53499658
test("idea migrate-storage refuses an unsafe --remote on a re-run against an already-ref workspace, even when nothing else in that branch would reach git", () => {
  const { primary } = repoWithWorktree();
  gdd(primary, ["init"]);
  const migrated = gdd(primary, ["idea", "migrate-storage"]);
  assert.equal(migrated.applied, true, JSON.stringify(migrated));

  // Directly poison both storage markers to already agree on an unsafe
  // remote, bypassing the controller entirely (as if written some other
  // way). With no stray ideas and both markers already matching the target
  // remote, every other check on this branch takes the early no-op return
  // without ever calling writeSharedStorageMarker or fetchRef -- so if this
  // call's own assertSafeRemote (gdd.mjs, the already-ref branch) did not
  // run, nothing downstream would either, and the unsafe value would pass
  // through silently instead of being refused.
  const unsafeRemote = "--upload-pack=touch /tmp/pwned;";
  writeFileSync(join(primary, ".gdd/storage.json"), JSON.stringify({ mode: "ref", remote: unsafeRemote }));
  writeSharedConfigValue(primary, "gdd.idea-storage.remote", unsafeRemote);

  const result = gdd(primary, ["idea", "migrate-storage", `--remote=${unsafeRemote}`]);
  assert.equal(result.ok, false, JSON.stringify(result));
  assert.equal(result.code, "invalid_remote");
});

// verifies: B-5fdc7b15
test("idea migrate-storage repairs a half-written shared marker left by a run that died between its two git config writes", () => {
  const { primary } = repoWithWorktree();
  gdd(primary, ["init"]);
  // simulate writeSharedStorageMarker dying after its first git config call
  writeSharedConfigValue(primary, "gdd.idea-storage.mode", "ref");
  assert.equal(sharedConfigValue(primary, "gdd.idea-storage.remote"), null, "the remote half was never written");

  const result = gdd(primary, ["idea", "migrate-storage"]);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.applied, true);
  assert.equal(
    sharedConfigValue(primary, "gdd.idea-storage.remote"), "origin",
    "the missing half must be backfilled, not treated as already matching \"origin\" by coincidence",
  );
});

// verifies: B-653a6aac, B-eb54d7c0
test("idea migrate-storage's already-ref branch reports a stray idea that already matches as removed from the working tree, not as a new ref", () => {
  const { primary, worktree } = repoWithWorktree();
  gdd(primary, ["init"]);
  gdd(worktree, ["init"]);

  const captured = gdd(worktree, [
    "idea", "capture", "--title", "checkout timeout", "--need", "payment step times out",
  ], { now: "2026-08-14T09:00:00Z" });
  // push its ref directly, leaving the working-tree copy in place -- a stray
  // idea whose ref already matches, not one migrate-storage still has to write
  migrateIdeaToRef(worktree, captured.idea_id, "origin", { actor: "tester", now: "2026-08-14T09:01:00Z" });

  gdd(primary, ["idea", "migrate-storage"]); // primary has nothing of its own; writes the shared marker

  const result = gdd(worktree, ["idea", "migrate-storage"]);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(result.already, [captured.idea_id]);
  assert.ok(
    !result.changes.some((line) => line.startsWith(`+ref refs/gdd/ideas/${captured.idea_id}`)),
    `must not claim a ref write for an idea already on a matching ref: ${JSON.stringify(result.changes)}`,
  );
  assert.ok(
    result.changes.some((line) => line.startsWith(`-.gdd/ideas/${captured.idea_id}`)),
    `must report the working-tree copy going away instead: ${JSON.stringify(result.changes)}`,
  );
  // the worktree never had a local .gdd/storage.json -- creating it now is a create
  assert.ok(result.changes.includes("+.gdd/storage.json"), JSON.stringify(result.changes));
});

// verifies: B-653a6aac, B-eb54d7c0
test("idea migrate-storage's first-time branch reports overwriting an existing local file and shared marker as a modify, not a create", () => {
  const { primary } = repoWithWorktree();
  gdd(primary, ["init"]);
  mkdirSync(join(primary, ".gdd"), { recursive: true });
  writeFileSync(join(primary, ".gdd/storage.json"), JSON.stringify({ mode: "filesystem" }));
  writeSharedConfigValue(primary, "gdd.idea-storage.mode", "ref");
  writeSharedConfigValue(primary, "gdd.idea-storage.remote", "origin");

  // the local file explicitly opts back into filesystem mode, so this run
  // takes the first-time branch even though the shared marker already says
  // ref -- and overwrites both
  const result = gdd(primary, ["idea", "migrate-storage"]);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(
    result.changes.slice().sort(),
    ["~.gdd/storage.json", "~shared git config gdd.idea-storage.mode/.remote"].sort(),
  );
});

// verifies: B-53499658
test("the shared ref-storage marker is read as git stores it: whitespace around ref is not ref, and a common dir ending in a space is its own", () => {
  const { primary } = repoWithWorktree();
  for (const stored of ["ref ", " ref", "\tref"]) {
    execFileSync("git", ["-C", primary, "config", "gdd.idea-storage.mode", stored], { stdio: "pipe" });
    assert.equal(readSharedConfig(primary, "gdd.idea-storage.mode"), stored);
    assert.deepEqual(storageConfig(primary), { mode: "filesystem" });
  }
  const parent = fixtureDir("gdd-refstore-space-");
  if (process.platform === "win32") {
    const suffixedCommon = join(parent, "meta ");
    const restore = withFakeGit(() => `if [ "$1" = "rev-parse" ]; then printf '%s\\n' ${JSON.stringify(suffixedCommon)}; exit 0; fi`);
    try {
      assert.equal(gitCommonDir(primary), suffixedCommon);
    } finally { restore(); }
  } else {
    const other = join(parent, "other");
    execFileSync("git", ["init", "-q", "--separate-git-dir", join(parent, "meta"), join(parent, "plain")], { stdio: "pipe" });
    execFileSync("git", ["init", "-q", "--separate-git-dir", join(parent, "meta "), other], { stdio: "pipe" });
    execFileSync("git", ["config", "--file", join(parent, "meta", "config"), "gdd.idea-storage.mode", "ref"], { stdio: "pipe" });
    assert.deepEqual(storageConfig(other), { mode: "filesystem" }, "the marker in meta/ belongs to another repository");
    execFileSync("git", ["config", "--file", join(parent, "meta ", "config"), "gdd.idea-storage.mode", "ref"], { stdio: "pipe" });
    assert.equal(storageConfig(other).mode, "ref");
  }
});

/** Three ideas captured in `a`, then `a`'s origin repointed at a fresh bare remote holding no idea refs. */
function threeIdeasThenEmptyRemote() {
  const { root, a, b } = twoClones();
  refMode(a);
  refMode(b);
  gdd(a, ["init"]);
  gdd(b, ["init"]);
  const ids = ["first", "second", "third"].map((word, index) => {
    const captured = gdd(a, ["idea", "capture", "--title", `${word} idea`, "--need", `a need long enough to validate, number ${index}`], { now: "2026-08-14T09:00:00Z" });
    assert.equal(captured.ok, true, JSON.stringify(captured));
    return captured.idea_id;
  }).sort();
  const empty = join(root, "empty.git");
  execFileSync("git", ["init", "--quiet", "--bare", empty], { stdio: "pipe" });
  execFileSync("git", ["-C", a, "remote", "set-url", "origin", empty], { stdio: "pipe" });
  return { a, b, ids };
}

function localIdeaRefs(workspace) {
  return execFileSync("git", ["-C", workspace, "for-each-ref", "--format=%(refname)", "refs/gdd/ideas/"], { encoding: "utf8" }).trim().split("\n").filter(Boolean);
}

// verifies: B-18e49cc7
test("gdd ideas against a remote holding no idea refs keeps every local idea ref and says the prune was skipped", () => {
  const { a, ids } = threeIdeasThenEmptyRemote();
  const listed = gdd(a, ["ideas"]);
  assert.equal(listed.ok, true, JSON.stringify(listed));
  assert.deepEqual(listed.ideas.map((idea) => idea.id).sort(), ids);
  assert.equal(listed.prune_skipped, "remote holds no idea refs");
  assert.deepEqual(localIdeaRefs(a), ids.map((id) => `refs/gdd/ideas/${id}`));
  // a second idea command whose listing skipped carries the same key, and still deletes nothing
  const history = gdd(a, ["ideas", "--history"]);
  assert.equal(history.prune_skipped, "remote holds no idea refs");
  assert.equal(localIdeaRefs(a).length, 3);
});

// verifies: B-18e49cc7
test("gdd ideas against a remote that holds idea refs carries no prune_skipped, and a ref deleted there is still pruned", () => {
  const { a, b } = twoClones();
  refMode(a);
  refMode(b);
  gdd(a, ["init"]);
  gdd(b, ["init"]);
  const kept = gdd(a, ["idea", "capture", "--title", "kept idea", "--need", "a need long enough to validate here"], { now: "2026-08-14T09:00:00Z" }).idea_id;
  const gone = gdd(a, ["idea", "capture", "--title", "gone idea", "--need", "a need long enough to validate here"], { now: "2026-08-14T09:00:00Z" }).idea_id;
  const before = gdd(b, ["ideas"]);
  assert.equal(Object.hasOwn(before, "prune_skipped"), false);
  assert.deepEqual(before.ideas.map((idea) => idea.id).sort(), [gone, kept].sort());
  execFileSync("git", ["-C", a, "push", "--quiet", "origin", `:refs/gdd/ideas/${gone}`], { stdio: "pipe" });
  const after = gdd(b, ["ideas"]);
  assert.equal(Object.hasOwn(after, "prune_skipped"), false);
  assert.deepEqual(after.ideas.map((idea) => idea.id), [kept]);
  assert.deepEqual(localIdeaRefs(b), [`refs/gdd/ideas/${kept}`]);
});

// verifies: B-18e49cc7
test("listRefs refuses ref_fetch_failed when the remote listing fails or prints a line of no recognized form, deleting nothing", () => {
  const { a, ids } = threeIdeasThenEmptyRemote();
  for (const script of [
    `if [ "$1" = "ls-remote" ]; then echo "fatal: remote unreachable" >&2; exit 128; fi`,
    `if [ "$1" = "ls-remote" ]; then echo "not an oid line"; exit 0; fi`,
    `if [ "$1" = "ls-remote" ]; then printf '0123456789012345678901234567890123456789\\trefs/heads/main\\n'; exit 0; fi`,
  ]) {
    const restore = withFakeGit(() => script);
    try {
      assert.throws(() => listRefs(a, "origin", "refs/gdd/ideas/"), (error) => error.code === "ref_fetch_failed", script);
    } finally {
      restore();
    }
    assert.deepEqual(localIdeaRefs(a), ids.map((id) => `refs/gdd/ideas/${id}`));
  }
});

// verifies: B-18e49cc7
test("a remote emptied between the listing and the fetch deletes no local idea ref", () => {
  const { a, b, remote } = twoClones();
  for (const name of ["IDEA-2026-08-one", "IDEA-2026-08-two", "IDEA-2026-08-three"]) {
    writeEntityFiles(a, "origin", `refs/gdd/ideas/${name}`, { "idea.json": "{}" }, { base: null, actor: "a", now: "2026-08-14T09:00:00Z", message: "capture" });
  }
  assert.equal(listRefs(b, "origin", "refs/gdd/ideas/").length, 3);
  const restore = withFakeGit((realGit) => `if [ "$1" = "fetch" ]; then "${realGit}" --git-dir="${remote}" for-each-ref --format='delete %(refname)' refs/gdd/ideas/ | "${realGit}" --git-dir="${remote}" update-ref --stdin; fi`);
  try {
    assert.deepEqual(listRefs(b, "origin", "refs/gdd/ideas/").sort(), ["IDEA-2026-08-one", "IDEA-2026-08-three", "IDEA-2026-08-two"]);
  } finally {
    restore();
  }
  assert.equal(execFileSync("git", ["--git-dir", remote, "for-each-ref", "refs/gdd/ideas/"], { encoding: "utf8" }), "", "the fixture emptied the remote");
  assert.equal(localIdeaRefs(b).length, 3);
  // the next listing sees an empty remote and skips the prune
  assert.equal(listRefs(b, "origin", "refs/gdd/ideas/").length, 3);
});

// verifies: B-03a81eed, B-d7f8b63d
// verifies: B-505ee531
test("migration refuses malformed stored bytes without writes, deletion or marker changes", () => {
  const { files } = JSON.parse(readFileSync(new URL("./fixtures/pre-readable-idea.json", import.meta.url), "utf8"));
  const id = JSON.parse(files["idea.json"]).id;
  for (const inherited of [false, true]) {
    for (const location of ["new-local", "existing-local", "remote", "distinct"]) {
      for (const name of ["idea.json", "idea.md", "events.jsonl"]) {
        const { a, remote } = twoClones();
        gdd(a, ["init"]);
        const local = join(a, ".gdd/ideas", id);
        mkdirSync(local, { recursive: true });
        const expected = Object.fromEntries(Object.entries(files).map(([key, text]) => [key, Buffer.from(text)]));
        const remoteFiles = { ...expected };
        // These raw bytes are independent of the production text decoder.
        const prefix = Buffer.from(name === "idea.md" ? "a" : files[name].slice(0, files[name].indexOf("Synthetic")));
        const suffix = Buffer.from(name === "idea.md" ? "b\n" : files[name].slice(files[name].indexOf("Synthetic") + 1));
        if (location !== "remote") expected[name] = Buffer.concat([prefix, Buffer.from([0xff]), suffix]);
        if (["remote", "distinct"].includes(location)) remoteFiles[name] = Buffer.concat([prefix, Buffer.from([0xfe]), suffix]);
        for (const [key, bytes] of Object.entries(expected)) writeFileSync(join(local, key), bytes);
        const ref = `refs/gdd/ideas/${id}`;
        if (location !== "new-local") writeEntityFiles(a, "origin", ref, remoteFiles, { base: null, actor: "tester", now: "2026-10-10T01:00:00Z", message: "raw byte control" });
        if (inherited) writeSharedStorageMarker(a, "origin");
        const config = readFileSync(join(a, ".git/config"));
        const refs = execFileSync("git", ["--git-dir", remote, "for-each-ref"], { stdio: "pipe" });
        for (const flags of [["--dry-run"], []]) {
          const result = gdd(a, ["idea", "migrate-storage", ...flags]);
          assert.equal(result.code, "unreadable_state", JSON.stringify({ inherited, location, name, result }));
          for (const [key, bytes] of Object.entries(expected)) assert.deepEqual(readFileSync(join(local, key)), bytes);
          assert.equal(existsSync(join(a, ".gdd/storage.json")), false);
          assert.deepEqual(readFileSync(join(a, ".git/config")), config);
          assert.deepEqual(execFileSync("git", ["--git-dir", remote, "for-each-ref"], { stdio: "pipe" }), refs);
          if (location !== "new-local") for (const [key, bytes] of Object.entries(remoteFiles)) assert.deepEqual(execFileSync("git", ["--git-dir", remote, "show", `${ref}:${key}`]), bytes);
        }
      }
    }
  }
});

// verifies: B-03a81eed, B-d7f8b63d
// verifies: B-505ee531
test("migration preserves valid Unicode and literal replacement characters as raw bytes", () => {
  const { files } = JSON.parse(readFileSync(new URL("./fixtures/pre-readable-idea.json", import.meta.url), "utf8"));
  const id = JSON.parse(files["idea.json"]).id;
  for (const inherited of [false, true]) for (const existing of [false, true]) {
    const { a, remote } = twoClones();
    gdd(a, ["init"]);
    const local = join(a, ".gdd/ideas", id);
    mkdirSync(local, { recursive: true });
    const expected = Object.fromEntries(Object.entries(files).map(([name, text]) => [name, Buffer.from(text.replaceAll("Synthetic", "Café 漢字 😀 \uFFFD"))]));
    // A document BOM is content and must not disappear while validating UTF-8.
    expected["idea.md"] = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), expected["idea.md"]]);
    for (const [name, bytes] of Object.entries(expected)) writeFileSync(join(local, name), bytes);
    const ref = `refs/gdd/ideas/${id}`;
    if (existing) writeEntityFiles(a, "origin", ref, expected, { base: null, actor: "tester", now: "2026-10-10T01:00:00Z", message: "Unicode control" });
    if (inherited) writeSharedStorageMarker(a, "origin");
    assert.equal(gdd(a, ["idea", "migrate-storage", "--dry-run"]).ok, true);
    for (const [name, bytes] of Object.entries(expected)) assert.deepEqual(readFileSync(join(local, name)), bytes);
    assert.equal(gdd(a, ["idea", "migrate-storage"]).ok, true);
    assert.equal(existsSync(local), false);
    for (const [name, bytes] of Object.entries(expected)) assert.deepEqual(execFileSync("git", ["--git-dir", remote, "show", `${ref}:${name}`]), bytes);
  }
});

// verifies: B-d7f8b63d
// verifies: B-505ee531
test("shared ref readers refuse malformed remote bytes in every stored file", () => {
  const { files } = JSON.parse(readFileSync(new URL("./fixtures/pre-readable-idea.json", import.meta.url), "utf8"));
  const id = JSON.parse(files["idea.json"]).id;
  for (const name of ["idea.json", "idea.md", "events.jsonl", "extra.txt"]) {
    const { a } = twoClones();
    refMode(a);
    const ref = `refs/gdd/ideas/${id}`;
    writeEntityFiles(a, "origin", ref, { ...files, [name]: Buffer.from([0x61, 0xff, 0x62, 0x0a]) }, { base: null, actor: "tester", now: "2026-10-10T01:00:00Z", message: "malformed reader control" });
    for (const read of [() => readEntityFiles(a, "origin", ref), () => readIdea(a, id), () => remoteSuccessors(a, "origin")]) {
      assert.throws(read, error => error.code === "unreadable_state");
    }
  }
});

/** Observe actual stored reads, and fail at any decoding of malformed bytes. */
function probeStoredReads(localRoot, callback) {
  const originalRead = fs.readFileSync;
  const originalExec = childProcess.execFileSync;
  const originalDecode = Buffer.prototype.toString;
  const buffers = new WeakSet();
  const reads = [];
  const decodes = [];
  const localRootNorm = localRoot.replace(/\\/g, "/");
  fs.readFileSync = function(path, options) {
    const stored = String(path).replace(/\\/g, "/").startsWith(`${localRootNorm}/`);
    if (stored) {
      reads.push({ path: String(path), encoding: options ?? null });
      assert.equal(options ?? null, null, "the first stored read must return raw bytes");
    }
    const result = originalRead(path, options);
    if (stored && Buffer.isBuffer(result)) buffers.add(result);
    return result;
  };
  childProcess.execFileSync = function(command, args, options) {
    const stored = /(?:^|[\\/])git(?:\.exe)?$/i.test(String(command)) && Array.isArray(args) && args.includes("show");
    if (stored) {
      reads.push({ path: args.at(-1), encoding: options.encoding ?? null });
      assert.equal(options.encoding ?? null, null, "Git must return raw blob bytes");
    }
    const result = originalExec(command, args, options);
    if (stored && Buffer.isBuffer(result)) buffers.add(result);
    return result;
  };
  Buffer.prototype.toString = function(...args) {
    if (buffers.has(this)) {
      assert.ok(isUtf8(this), "malformed stored bytes reached text decoding");
      decodes.push(this);
    }
    return originalDecode.apply(this, args);
  };
  syncBuiltinESMExports();
  try { return callback({ reads, decodes }); }
  finally {
    fs.readFileSync = originalRead;
    childProcess.execFileSync = originalExec;
    Buffer.prototype.toString = originalDecode;
    syncBuiltinESMExports();
  }
}

// verifies: B-505ee531, B-d7f8b63d
test("first stored reads validate raw local and remote files before decoding", () => {
  const id = "IDEA-2026-10-first-read";
  const valid = {
    "idea.json": '{"title":"Café 漢字 😀 �"}\n',
    "idea.md": '\uFEFF# Café 漢字 😀 �\n',
    "events.jsonl": 'unrecognized history �\n',
  };
  for (const location of ["local", "remote"]) {
    for (const malformed of [null, "idea.json", "idea.md", "events.jsonl"]) {
      const { a } = twoClones();
      const local = join(a, ".gdd/ideas", id);
      mkdirSync(local, { recursive: true });
      const files = Object.fromEntries(Object.entries(valid).map(([name, text]) => [name, Buffer.from(text)]));
      if (malformed) files[malformed] = malformed === "idea.json"
        ? Buffer.concat([Buffer.from('{"title":"'), Buffer.from([0xff]), Buffer.from('"}\n')])
        : Buffer.from([0x61, 0xff, 0x62, 0x0a]);
      for (const [name, bytes] of Object.entries(files)) writeFileSync(join(local, name), bytes);
      const ref = `refs/gdd/ideas/${id}`;
      if (location === "remote") writeEntityFiles(a, "origin", ref, files, { base: null, actor: "tester", now: "2026-10-10T01:00:00Z", message: "first-read fixture" });
      probeStoredReads(local, ({ reads, decodes }) => {
        const read = () => location === "local" ? ideaFilesFromWorkspace(a, id) : readEntityFiles(a, "origin", ref).files;
        if (malformed) assert.throws(read, error => error.code === "unreadable_state" && !error.message.includes("malformed stored bytes reached") && !error.message.includes("first stored read"));
        else {
          assert.deepEqual(read(), valid);
          assert.equal(decodes.length, 3);
        }
        assert.ok(reads.length > 0);
        assert.ok(reads.every(read => read.encoding === null));
        assert.equal(new Set(reads.map(read => read.path)).size, reads.length, "validated stored text must be used without rereading");
        if (location === "local" || !malformed) assert.equal(reads.filter(read => read.path.endsWith("idea.json")).length, 1);
      });
      for (const [name, bytes] of Object.entries(files)) assert.deepEqual(readFileSync(join(local, name)), bytes);
    }
  }
});

// verifies: B-505ee531
test("first-read instrumentation detects encoded reads and malformed buffer decoding", () => {
  const root = fixtureDir("gdd-first-read-negative-");
  const path = join(root, "idea.json");
  writeFileSync(path, Buffer.from([0xff]));
  probeStoredReads(root, () => {
    assert.throws(() => fs.readFileSync(path, "utf8"), /first stored read/);
    assert.throws(() => fs.readFileSync(path).toString("utf8"), /malformed stored bytes reached/);
  });
  assert.deepEqual(readFileSync(path), Buffer.from([0xff]));
});

// verifies: B-03a81eed, B-505ee531
test("validated snapshot JSON refuses before document reads and keeps absence ordering", () => {
  const root = fixtureDir("gdd-first-read-json-");
  const id = "IDEA-2026-10-json-order";
  const local = join(root, ".gdd/ideas", id);
  assert.throws(() => ideaFilesFromWorkspace(root, id), error => error.code === "unknown_idea" && error.details.idea_id === id);
  mkdirSync(local, { recursive: true });
  for (const text of ["{broken JSON", '\uFEFF{"title":"BOM snapshot"}']) {
    writeFileSync(join(local, "idea.json"), text);
    writeFileSync(join(local, "idea.md"), Buffer.from([0xff]));
    probeStoredReads(local, ({ reads }) => {
      assert.throws(() => ideaFilesFromWorkspace(root, id), error => error.code === "unreadable_state" && error.details.path === join(local, "idea.json") && error.message.startsWith(`cannot read ${join(local, "idea.json")}: `));
      assert.deepEqual(reads, [{ path: join(local, "idea.json"), encoding: null }]);
    });
  }
  rmSync(join(local, "idea.md"));
  writeFileSync(join(local, "idea.json"), '{"title":"valid �"}');
  assert.deepEqual(ideaFilesFromWorkspace(root, id), { "idea.json": '{"title":"valid �"}' });
});
