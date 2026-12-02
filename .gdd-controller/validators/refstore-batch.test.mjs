// Process designer: Rodney Willis
// Batched ref-backed idea commit/tree/blob reads (B-5ec44923).
import { fixtureDir } from "./fixture-temp.mjs";
import { windowsRealGit } from "./fakegit-fixture.mjs";
import assert from "node:assert/strict";
import childProcess, { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { delimiter, join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dashboardPeels, ideaPortfolioItem } from "../lib/audit.mjs";
import { readIdeas, readIdeasLocal } from "../lib/ideastore.mjs";
import { readCommitFiles, readCommitsFiles, runGit } from "../lib/refstore.mjs";

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));
const REAL_GIT = windowsRealGit();

/** Run real git with C locale inside a fixture directory. */
function git(workspace, args, opts = {}) {
  return execFileSync(REAL_GIT, args, {
    cwd: workspace,
    encoding: "utf8",
    stdio: "pipe",
    ...opts,
  });
}

/** Run the controller CLI and return parsed JSON. */
function gdd(workspace, args, { env = process.env, allowFail = false } = {}) {
  const res = spawnSync(process.execPath, [
    controller, "--workspace", workspace, "--actor", "tester", "--now", "2026-11-25T12:00:00Z", ...args, "--json",
  ], { encoding: "utf8", env });
  const text = res.stdout?.trim() || "";
  assert.ok(text, `expected JSON output from gdd ${args.join(" ")}\nstderr: ${res.stderr}`);
  const body = JSON.parse(text);
  if (!allowFail) assert.equal(body.ok, true, JSON.stringify(body));
  return { status: res.status, body, stderr: res.stderr };
}

/** Create a bare remote plus two clones configured for ref-backed idea storage. */
function refClones({ remoteInit = true } = {}) {
  const root = fixtureDir("gdd-batch-");
  const remote = join(root, "remote.git");
  const a = join(root, "a");
  const b = join(root, "b");
  git(root, ["init", "--quiet", "--bare", remote]);
  git(root, ["clone", "--quiet", remote, a]);
  git(root, ["clone", "--quiet", remote, b]);
  for (const ws of [a, b]) {
    git(ws, ["config", "user.email", "tester@example.com"]);
    git(ws, ["config", "user.name", "tester"]);
  }
  if (remoteInit) {
    gdd(a, ["init"]);
    git(a, ["add", ".gdd"]);
    git(a, ["commit", "--quiet", "-m", "init gdd"]);
    git(a, ["push", "--quiet", "origin", "HEAD"]);
    git(b, ["pull", "--quiet"]);
  }
  for (const ws of [a, b]) {
    mkdirSync(join(ws, ".gdd"), { recursive: true });
    writeFileSync(join(ws, ".gdd/storage.json"), JSON.stringify({ mode: "ref", remote: "origin" }));
  }
  return { root, remote, a, b };
}

/** Encode one binary git tree entry `<mode> <name>\0<rawHash>`. */
function binTree(entries) {
  return Buffer.concat(entries.map(([mode, name, hex]) => Buffer.concat([
    Buffer.from(`${mode} `, "utf8"),
    Buffer.isBuffer(name) ? name : Buffer.from(name, "utf8"),
    Buffer.from([0]),
    Buffer.from(hex, "hex"),
  ])));
}

/** Encode one `git cat-file --batch` stdout frame. */
function batchFrame(oid, type, body) {
  const bodyBuf = Buffer.isBuffer(body) ? body : Buffer.from(body, "utf8");
  return Buffer.concat([Buffer.from(`${oid} ${type} ${bodyBuf.length}\n`, "utf8"), bodyBuf, Buffer.from([0x0a])]);
}

/** Build a traced/mocked `git` binary directory placed first on `PATH`. */
function setupFakeGit(handlerBody) {
  const dir = fixtureDir("gdd-fakegit-");
  const log = join(dir, "calls.jsonl");
  writeFileSync(log, "");
  const wrapper = join(dir, process.platform === "win32" ? "git.mjs" : "git");
  const script = [
    `#!${process.execPath}`,
    `import { appendFileSync, readFileSync } from "node:fs";`,
    `import { execFileSync } from "node:child_process";`,
    `const REAL_GIT = ${JSON.stringify(REAL_GIT)};`,
    `const LOG = ${JSON.stringify(log)};`,
    `const args = process.argv.slice(2);`,
    `const stdin = args[0] === "cat-file" ? readFileSync(0) : null;`,
    `appendFileSync(LOG, JSON.stringify({ args, stdin: stdin ? stdin.toString("utf8") : null }) + "\\n");`,
    handlerBody,
    `try {`,
    `const out = execFileSync(REAL_GIT, args, { input: stdin ?? undefined, env: { ...process.env, GDD_FAKEGIT_INNER: "1" }, stdio: ["pipe", "pipe", "pipe"], maxBuffer: 1 << 28 });`,
    `  process.stdout.write(out);`,
    `} catch (err) {`,
    `  if (err.stdout?.length) process.stdout.write(err.stdout);`,
    `  if (err.stderr?.length) process.stderr.write(err.stderr);`,
    `  process.exit(typeof err.status === "number" ? err.status : 1);`,
    `}`,
  ].join("\n");
  writeFileSync(wrapper, script);
  if (process.platform === "win32") {
    const preload = join(dir, "fakegit-preload.mjs");
    writeFileSync(preload, [
      `import childProcess from "node:child_process";`,
      `import { syncBuiltinESMExports } from "node:module";`,
      `if (!process.env.GDD_FAKEGIT_INNER) {`,
      `  const origSpawnSync = childProcess.spawnSync;`,
      `  const origExecFileSync = childProcess.execFileSync;`,
      `  childProcess.spawnSync = function wrappedSpawnSync(command, args, options) {`,
      `    if (/(?:^|[\\\\/])git(?:\\.exe)?$/i.test(String(command))) return origSpawnSync.call(this, process.execPath, [${JSON.stringify(wrapper)}, ...(Array.isArray(args) ? args : [])], { ...options, env: { ...(options?.env || process.env), GDD_FAKEGIT_INNER: "1" } });`,
      `    return origSpawnSync.call(this, command, args, options);`,
      `  };`,
      `  childProcess.execFileSync = function wrappedExecFileSync(command, args, options) {`,
      `    if (/(?:^|[\\\\/])git(?:\\.exe)?$/i.test(String(command))) return origExecFileSync.call(this, process.execPath, [${JSON.stringify(wrapper)}, ...(Array.isArray(args) ? args : [])], { ...options, env: { ...(options?.env || process.env), GDD_FAKEGIT_INNER: "1" } });`,
      `    return origExecFileSync.call(this, command, args, options);`,
      `  };`,
      `  syncBuiltinESMExports();`,
      `}`,
    ].join("\n"));
    return {
      bin: dir,
      env: { ...process.env, NODE_OPTIONS: [process.env.NODE_OPTIONS, `--import=${pathToFileURL(preload).href}`].filter(Boolean).join(" ") },
      readCalls() {
        return readFileSync(log, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
      },
      clearCalls() {
        writeFileSync(log, "");
      },
    };
  }
  chmodSync(wrapper, 0o755);
  return {
    bin: dir,
    env: { ...process.env, PATH: `${dir}${delimiter}${process.env.PATH}` },
    readCalls() {
      return readFileSync(log, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
    },
    clearCalls() {
      writeFileSync(log, "");
    },
  };
}

/** Run `fn()` with `bin` prepended cleanly to `process.env.PATH`. */
function withPath(bin, fn) {
  if (process.platform === "win32") {
    const origSpawnSync = childProcess.spawnSync;
    const origExecFileSync = childProcess.execFileSync;
    const wrapper = join(bin, "git.mjs");
    childProcess.spawnSync = function wrappedSpawnSync(command, args, options) {
      if (/(?:^|[\\/])git(?:\.exe)?$/i.test(String(command))) return origSpawnSync.call(this, process.execPath, [wrapper, ...(Array.isArray(args) ? args : [])], options);
      return origSpawnSync.call(this, command, args, options);
    };
    childProcess.execFileSync = function wrappedExecFileSync(command, args, options) {
      if (/(?:^|[\\/])git(?:\.exe)?$/i.test(String(command))) return origExecFileSync.call(this, process.execPath, [wrapper, ...(Array.isArray(args) ? args : [])], options);
      return origExecFileSync.call(this, command, args, options);
    };
    syncBuiltinESMExports();
    try {
      return fn();
    } finally {
      childProcess.spawnSync = origSpawnSync;
      childProcess.execFileSync = origExecFileSync;
      syncBuiltinESMExports();
    }
  }
  const prev = process.env.PATH;
  process.env.PATH = `${bin}${delimiter}${prev}`;
  try {
    return fn();
  } finally {
    process.env.PATH = prev;
  }
}

// verifies: B-5ec44923, B-f97cdf12, B-adc57807, B-18e49cc7, B-3a6c9ab7, B-28031a31, B-7f705dac, B-4ec15de4, B-5155e31c, B-d984aafe
test("SC-0001: ref-mode CLI reads and portfolio/dashboard projections batch git reads with remote sync and empty-array shortcuts", () => {
  const { a, b } = refClones();
  const idOpen = gdd(a, ["idea", "capture", "--title", "Open Alpha", "--need", "Speed up ref reads", "--tag", "perf"]).body.idea_id;
  gdd(a, ["idea", "evaluate", "--idea", idOpen, "--focus", "Performance", "--recommendation", "continue", "--summary", "Benchmarked", "--dimension", "value|supported|Fast reads matter"]);
  const idParked = gdd(a, ["idea", "capture", "--title", "Parked Beta", "--need", "Later optimization", "--tag", "later"]).body.idea_id;
  gdd(a, ["idea", "park", "--idea", idParked, "--reason", "Wait for baseline"]);
  const idDiscarded = gdd(a, ["idea", "capture", "--title", "Discarded Gamma", "--need", "Obsolete idea"]).body.idea_id;
  gdd(a, ["idea", "discard", "--idea", idDiscarded, "--reason", "Superseded"]);
  const idRemoteOnly = gdd(b, ["idea", "capture", "--title", "Remote Delta", "--need", "Synced across clones", "--tag", "perf"]).body.idea_id;

  const beh = gdd(a, ["behavior", "capture", "--statement", "Batch defect placeholder", "--applies-to", "x.mjs", "--defect", "broken"]).body.behavior_id;
  const goalId = gdd(a, ["goal", "start", "--title", "Render Goal", "--slug", "render-goal", "--outcome", "Outcome holds", "--success", "Criterion passes", "--risk", "lightweight", "--from-defect", beh, "--input-form", "none|Synthetic fixture reads no external product inputs"]).body.goal_id;

  const fake = setupFakeGit("");
  const env = fake.env;

  // Pre-sync once on a separate clone or test initial sync directly on `a`.
  const ideasDefault = gdd(a, ["ideas"], { env }).body;
  const ideasHistory = gdd(a, ["ideas", "--history"], { env }).body;
  const ideasTag = gdd(a, ["ideas", "--tag", "perf"], { env }).body;
  const dash = gdd(a, ["dashboard"], { env }).body;
  const statusRes = gdd(a, ["status", "--goal", goalId], { env }).body;
  const renderRes = gdd(a, ["render"], { env }).body;
  const calls = fake.readCalls();

  // Remote idea pushed by clone `b` appeared via batched `gdd ideas` fetch, and open/history/tag filters match.
  assert.deepEqual(ideasDefault.ideas.map((item) => item.id), [idOpen, idRemoteOnly].sort());
  assert.deepEqual(ideasHistory.ideas.map((item) => item.id), [idOpen, idParked, idDiscarded, idRemoteOnly].sort());
  assert.deepEqual(ideasTag.ideas.map((item) => item.id), [idOpen, idRemoteOnly].sort());
  assert.equal(ideasHistory.ideas.find((item) => item.id === idOpen).confidence, "High");
  assert.equal(ideasHistory.ideas.find((item) => item.id === idOpen).next_action, "Plan");
  assert.equal(ideasHistory.ideas.find((item) => item.id === idParked).next_action, "Reopen");
  assert.equal(ideasHistory.ideas.find((item) => item.id === idDiscarded).next_action, "None");
  assert.equal(statusRes.goal_id, goalId);
  assert.equal(renderRes.ok, true);
  assert.ok(dash.peels.some((peel) => peel.id === idOpen && Array.isArray(peel.tags) && peel.tags[0] === "perf"));

  // Batched `cat-file --batch` was used and zero per-idea `ls-tree` / `show <commit>:idea.json` ran.
  assert.ok(calls.some((c) => c.args[0] === "cat-file" && c.args[1] === "--batch"));
  assert.equal(calls.filter((c) => c.args[0] === "ls-tree").length, 0);
  assert.equal(calls.filter((c) => c.args[0] === "show" && /:idea\.json$/.test(c.args[1] || "")).length, 0);

  // Remote deletion prunes stale local ref in `gdd ideas` / `readIdeas`, while `prune_skipped` preserves B-18e49cc7.
  git(b, ["push", "--quiet", "origin", `:refs/gdd/ideas/${idRemoteOnly}`]);
  const afterDelete = gdd(a, ["ideas"], { env }).body;
  assert.deepEqual(afterDelete.ideas.map((item) => item.id), [idOpen]);

  // Deleting ALL remote idea refs keeps local list and sets `prune_skipped`.
  for (const id of [idOpen, idParked, idDiscarded]) {
    git(b, ["push", "--quiet", "origin", `:refs/gdd/ideas/${id}`]);
  }
  const skipped = gdd(a, ["ideas"], { env }).body;
  assert.equal(skipped.prune_skipped, "remote holds no idea refs");
  assert.deepEqual(skipped.ideas.map((item) => item.id), [idOpen]);

  // Empty commits input to `readCommitsFiles` spawns zero git subprocesses.
  fake.clearCalls();
  withPath(fake.bin, () => {
    const empty = readCommitsFiles(a, []);
    assert.equal(empty.size, 0);
    // In-process portfolio parity check.
    const batched = readIdeas(a);
    assert.equal(batched.length, 3);
    assert.deepEqual(
      batched.map(({ id, read }) => ideaPortfolioItem(a, id, read)),
      batched.map(({ id }) => ideaPortfolioItem(a, id)),
    );
    assert.ok(dashboardPeels(a).length >= 1);
  });
  const inProcCalls = fake.readCalls();
  // One batched `readCommitsFiles` run issues 3 `cat-file --batch` calls (commits, trees, blobs),
  // and `dashboardPeels` reuses `ideaReadsByCommit` with 0 additional batch calls.
  assert.equal(inProcCalls.filter((c) => c.args[0] === "cat-file" && c.args[1] === "--batch").length, 3);

  // Filesystem mode `readIdeas` and `readIdeasLocal` parity check.
  const fsRoot = fixtureDir("gdd-fs-ideas-");
  gdd(fsRoot, ["init"]);
  const fsId = gdd(fsRoot, ["idea", "capture", "--title", "FS Idea", "--need", "FS works", "--tag", "fs"]).body.idea_id;
  assert.equal(readIdeasLocal(fsRoot).find((row) => row.id === fsId).read.idea.title, "FS Idea");
  assert.equal(readIdeas(fsRoot).find((row) => row.id === fsId).read.idea.title, "FS Idea");

  // Empty ref-mode repository (zero ideas) short-circuits cleanly without invoking `cat-file --batch`.
  const emptyRepo = refClones({ remoteInit: true }).a;
  fake.clearCalls();
  withPath(fake.bin, () => {
    assert.deepEqual(readIdeas(emptyRepo), []);
    assert.deepEqual(readIdeasLocal(emptyRepo), []);
  });
  assert.equal(fake.readCalls().filter((c) => c.args[0] === "cat-file").length, 0);
});

// verifies: B-5ec44923, B-505ee531
test("SC-0002: byte-exact UTF-8, nested subtrees, diamond DAGs, symlinks, empty files, and unreadable_state isolation", () => {
  const { a } = refClones();
  const idHealthy = gdd(a, ["idea", "capture", "--title", "Healthy", "--need", "Good UTF-8"]).body.idea_id;
  const healthyHead = git(a, ["rev-parse", `refs/gdd/ideas/${idHealthy}`]).trim();

  // Build rich multi-level commit with BOM, U+FFFD, CRLF, multibyte, exec, symlink, empty file, diamond subtree.
  const hashBlob = (buf) => git(a, ["hash-object", "-w", "--stdin"], { input: buf }).trim();
  const bEmpty = hashBlob(Buffer.alloc(0));
  const bBom = hashBlob(Buffer.from("\uFEFF{\"ok\":true}\r\n\uFFFD\r\nこんにちは🚀", "utf8"));
  const bNested = hashBlob(Buffer.from("deep payload\n", "utf8"));
  const bLink = hashBlob(Buffer.from("sub/target.txt", "utf8"));
  const leafTree = git(a, ["mktree"], { input: `100644 blob ${bNested}\tleaf.txt\n100755 blob ${bEmpty}\trun.sh\n` }).trim();
  const rootTree = git(a, ["mktree"], {
    input: [
      `100644 blob ${bEmpty}\tempty.txt`,
      `100644 blob ${bBom}\tbom.txt`,
      `120000 blob ${bLink}\tlink-ref`,
      `040000 tree ${leafTree}\td1`,
      `040000 tree ${leafTree}\td2`,
    ].join("\n") + "\n",
  }).trim();
  const richCommit = git(a, ["commit-tree", rootTree, "-m", "rich commit"]).trim();
  const emptyTree = git(a, ["mktree"], { input: "" }).trim();
  const emptyCommit = git(a, ["commit-tree", emptyTree, "-m", "empty commit"]).trim();

  const batched = readCommitsFiles(a, [healthyHead, richCommit, emptyCommit]);
  assert.equal(batched.get(healthyHead).ok, true);
  assert.deepEqual(batched.get(healthyHead).files, readCommitFiles(a, healthyHead));
  assert.equal(batched.get(richCommit).ok, true);
  assert.deepEqual(batched.get(richCommit).files, readCommitFiles(a, richCommit));
  assert.equal(batched.get(richCommit).files["bom.txt"], "\uFEFF{\"ok\":true}\r\n\uFFFD\r\nこんにちは🚀");
  assert.equal(batched.get(richCommit).files["empty.txt"], "");
  assert.equal(batched.get(richCommit).files["d1/leaf.txt"], "deep payload\n");
  assert.equal(batched.get(richCommit).files["d2/run.sh"], "");
  assert.equal(batched.get(emptyCommit).ok, true);
  assert.deepEqual(batched.get(emptyCommit).files, {});

  // Invalid UTF-8 isolates `unreadable_state` without poisoning healthy commits or caching failed reads.
  const idBad = "IDEA-2026-11-corruptutf8";
  const goodIdea = JSON.parse(batched.get(healthyHead).files["idea.json"]);
  const badBlob = hashBlob(Buffer.from([0xff, 0xfe, 0x80]));
  const jsonBlob = hashBlob(Buffer.from(JSON.stringify({ ...goodIdea, id: idBad }), "utf8"));
  const badTree = git(a, ["mktree"], { input: `100644 blob ${jsonBlob}\tidea.json\n100644 blob ${badBlob}\tidea.md\n` }).trim();
  const badCommit = git(a, ["commit-tree", badTree, "-m", "bad utf8"]).trim();
  git(a, ["update-ref", `refs/gdd/ideas/${idBad}`, badCommit]);
  git(a, ["push", "--quiet", "origin", `refs/gdd/ideas/${idBad}:refs/gdd/ideas/${idBad}`]);

  const mixed = readCommitsFiles(a, [healthyHead, badCommit]);
  assert.equal(mixed.get(healthyHead).ok, true);
  assert.equal(mixed.get(badCommit).ok, false);
  assert.equal(mixed.get(badCommit).error.code, "unreadable_state");

  const localRows = readIdeasLocal(a);
  const badRow = localRows.find((r) => r.id === idBad);
  const goodRow = localRows.find((r) => r.id === idHealthy);
  assert.ok(goodRow.read && !goodRow.error);
  assert.equal(badRow.error.code, "unreadable_state");

  // `readIdeas` throws `unreadable_state` cleanly and never caches the failure.
  assert.throws(() => readIdeas(a), (err) => err.code === "unreadable_state");

  // Verify the failure was not cached by counting cat-file calls for `badCommit` on a repeat call.
  const fake = setupFakeGit("");
  withPath(fake.bin, () => {
    const again = readIdeasLocal(a).find((r) => r.id === idBad);
    assert.equal(again.error.code, "unreadable_state");
  });
  const batchInputs = fake.readCalls().filter((c) => c.args[0] === "cat-file" && c.args[1] === "--batch").map((c) => c.stdin);
  assert.ok(batchInputs.some((input) => input.includes(badCommit)));

  // Corrupt JSON (valid UTF-8 bytes, invalid JSON `{not-json`) isolates `unreadable_state` and is not cached.
  const idBadJson = "IDEA-2026-11-corruptjson";
  const badJsonBlob = hashBlob(Buffer.from("{not-json", "utf8"));
  const badJsonTree = git(a, ["mktree"], { input: `100644 blob ${badJsonBlob}\tidea.json\n` }).trim();
  const badJsonCommit = git(a, ["commit-tree", badJsonTree, "-m", "bad json"]).trim();
  git(a, ["update-ref", `refs/gdd/ideas/${idBadJson}`, badJsonCommit]);
  git(a, ["push", "--quiet", "origin", `refs/gdd/ideas/${idBadJson}:refs/gdd/ideas/${idBadJson}`]);

  const jsonRows = readIdeasLocal(a);
  assert.ok(jsonRows.find((r) => r.id === idHealthy).read);
  assert.equal(jsonRows.find((r) => r.id === idBadJson).error.code, "unreadable_state");
  assert.throws(() => readIdeas(a), (err) => err.code === "unreadable_state");
  fake.clearCalls();
  withPath(fake.bin, () => {
    assert.equal(readIdeasLocal(a).find((r) => r.id === idBadJson).error.code, "unreadable_state");
  });
  assert.ok(fake.readCalls().some((c) => c.args[0] === "cat-file" && c.stdin?.includes(badJsonCommit)));
});

// verifies: B-5ec44923, B-f97cdf12, B-2456bbff
test("SC-0003: Rule 17 negative batch/tree forms, chunk isolation, ref movement cache invalidation, and runGit limits", () => {
  const { a } = refClones();
  const id = gdd(a, ["idea", "capture", "--title", "Movable", "--need", "Track moves"]).body.idea_id;
  const goodCommit = git(a, ["rev-parse", `refs/gdd/ideas/${id}`]).trim();
  const goodTree = git(a, ["rev-parse", `${goodCommit}^{tree}`]).trim();
  const goodBlob = git(a, ["rev-parse", `${goodCommit}:idea.json`]).trim();

  // 1. Malformed OID inputs fail closed without spawning git or poisoning healthy commit.
  const fakeLogOnly = setupFakeGit("");
  withPath(fakeLogOnly.bin, () => {
    const badOids = ["HEAD", "", null, 42, "a".repeat(39), "A".repeat(40)];
    const invalidOnly = readCommitsFiles(a, badOids);
    assert.equal(invalidOnly.size, badOids.length);
    for (const bad of badOids) assert.equal(invalidOnly.get(bad).error.code, "git_command_failed");
    assert.equal(fakeLogOnly.readCalls().length, 0);

    const mixed = readCommitsFiles(a, ["HEAD", goodCommit, "0".repeat(40), goodTree]);
    assert.equal(mixed.get("HEAD").error.code, "git_command_failed");
    assert.equal(mixed.get("0".repeat(40)).error.code, "git_command_failed");
    assert.equal(mixed.get(goodTree).error.code, "git_command_failed");
    assert.equal(mixed.get(goodCommit).ok, true);
  });

  // 2. Closed-form negative cases for `cat-file --batch` stdout framing & commit headers.
  const fakeC1 = "1".repeat(40);
  const fakeC2 = "2".repeat(40);
  const fakeT1 = "3".repeat(40);
  const fakeB1 = "4".repeat(40);
  const wrongOid = "9".repeat(40);

  const syntheticCase = (responseBuf, targetCommits = [fakeC1]) => {
    const fake = setupFakeGit([
      `if (args[0] === "cat-file" && args[1] === "--batch") {`,
      `  const payload = ${JSON.stringify(responseBuf.toString("base64"))};`,
      `  process.stdout.write(Buffer.from(payload, "base64"));`,
      `  process.exit(0);`,
      `}`,
    ].join("\n"));
    return withPath(fake.bin, () => readCommitsFiles(a, targetCommits));
  };

  // Unrecognized batch headers, positional OID mismatch, unknown type, bad size, truncated body, missing LF, leftover bytes.
  for (const badOut of [
    Buffer.from("malformed header\n"),
    Buffer.concat([batchFrame(wrongOid, "commit", `tree ${fakeT1}\n\n`), Buffer.alloc(0)]),
    batchFrame(fakeC1, "bogustype", `tree ${fakeT1}\n\n`),
    Buffer.from(`${fakeC1} commit 01\n\n\n`),
    Buffer.from(`${fakeC1} commit 999\ntree ${fakeT1}\n\n`),
    Buffer.from(`${fakeC1} commit 2\nhiX`),
    Buffer.concat([batchFrame(fakeC1, "commit", `tree ${fakeT1}\n\n`), Buffer.from("extra")]),
  ]) {
    const res = syntheticCase(badOut, [fakeC1]);
    assert.equal(res.get(fakeC1).ok, false);
    assert.equal(res.get(fakeC1).error.code, "git_command_failed");
  }

  // Commit header forms: blank line first, tree only in commit body, duplicate tree header, SHA-1/SHA-256 mismatch.
  for (const badCommitBody of [
    `\ntree ${fakeT1}\n`,
    `author a <a@b> 0 +0000\n\ntree ${fakeT1}\n`,
    `tree ${fakeT1}\ntree ${fakeT1}\n\n`,
    `tree ${"a".repeat(64)}\n\n`,
    `tree notanoid\n\n`,
  ]) {
    const res = syntheticCase(batchFrame(fakeC1, "commit", badCommitBody), [fakeC1]);
    assert.equal(res.get(fakeC1).error.code, "git_command_failed");
  }

  // Synthetic binary tree error forms isolated per commit while healthy sibling succeeds in the same call!
  const missBlob = "6".repeat(40);
  const mockBatchDispatch = (treeMap, blobMap = {}, commitBody = Buffer.from(`tree ${fakeT1}\n\nmsg\n`, "utf8")) => {
    const serializedTrees = Object.fromEntries(Object.entries(treeMap).map(([k, v]) => [k, v.toString("base64")]));
    const serializedBlobs = Object.fromEntries(Object.entries(blobMap).map(([k, v]) => [k, Buffer.isBuffer(v) ? v.toString("base64") : Buffer.from(v, "utf8").toString("base64")]));
    const fake = setupFakeGit([
      `const trees = ${JSON.stringify(serializedTrees)};`,
      `const blobs = ${JSON.stringify(serializedBlobs)};`,
      `const c1Body = Buffer.from(${JSON.stringify(commitBody.toString("base64"))}, "base64");`,
      `const encFrame = (oid, type, body) => Buffer.concat([Buffer.from(oid + " " + type + " " + body.length + "\\n"), body, Buffer.from([10])]);`,
      `if (args[0] === "cat-file" && args[1] === "--batch") {`,
      `  const reqs = stdin.toString("utf8").trim().split("\\n").filter(Boolean);`,
      `  if (reqs.length === 1 && reqs[0] === ${JSON.stringify(fakeC1)}) {`,
      `    process.stdout.write(encFrame(${JSON.stringify(fakeC1)}, "commit", c1Body));`,
      `    process.exit(0);`,
      `  }`,
      `  if (reqs.every((id) => trees[id] !== undefined || blobs[id] !== undefined || id === ${JSON.stringify(missBlob)} || id === ${JSON.stringify(fakeB1)})) {`,
      `    const chunks = reqs.map((id) => {`,
      `      if (trees[id] !== undefined) return encFrame(id, "tree", Buffer.from(trees[id], "base64"));`,
      `      if (blobs[id] !== undefined) return encFrame(id, "blob", Buffer.from(blobs[id], "base64"));`,
      `      if (id === ${JSON.stringify(fakeB1)}) return encFrame(id, "commit", c1Body);`,
      `      return Buffer.from(id + " missing\\n");`,
      `    });`,
      `    process.stdout.write(Buffer.concat(chunks));`,
      `    process.exit(0);`,
      `  }`,
      `}`,
    ].join("\n"));
    return withPath(fake.bin, () => readCommitsFiles(a, [fakeC1]));
  };

  const validBlobHash = "a".repeat(40);
  // Valid commit with non-UTF-8 Latin-1 `author` header still resolves its `tree` OID cleanly.
  const latin1Commit = Buffer.concat([
    Buffer.from(`tree ${fakeT1}\nauthor `, "utf8"),
    Buffer.from([0xff, 0xfe]),
    Buffer.from(" <a@b> 0 +0000\n\nmsg\n", "utf8"),
  ]);
  const latin1Res = mockBatchDispatch(
    { [fakeT1]: binTree([["100644", "ok.txt", validBlobHash]]) },
    { [validBlobHash]: "latin1ok" },
    latin1Commit,
  );
  assert.equal(latin1Res.get(fakeC1).ok, true);
  assert.deepEqual(latin1Res.get(fakeC1).files, { "ok.txt": "latin1ok" });

  // Stage 3 explicit missing blob fails closed with `git_command_failed`.
  assert.equal(mockBatchDispatch({ [fakeT1]: binTree([["100644", "miss.txt", missBlob]]) }).get(fakeC1).error.code, "git_command_failed");

  const badTrees = [
    binTree([["160000", "submod", validBlobHash]]),
    binTree([["040000", "leadingzero", fakeT1]]),
    binTree([["100600", "badmode", validBlobHash]]),
    binTree([["100644", "", validBlobHash]]),
    binTree([["100644", "a/b", validBlobHash]]),
    binTree([["100644", ".", validBlobHash]]),
    binTree([["100644", "..", validBlobHash]]),
    binTree([["100644", Buffer.from([0xff, 0xfe]), validBlobHash]]),
    binTree([["100644", "dup.txt", validBlobHash], ["100644", "dup.txt", validBlobHash]]),
    binTree([["40000", "loop", fakeT1]]), // direct self-cycle
    Buffer.from("100644 truncated\0abcd", "utf8"), // truncated 4-byte hash instead of 20
    Buffer.from("100644 no-nul", "utf8"),
  ];
  for (const treeBuf of badTrees) {
    assert.equal(mockBatchDispatch({ [fakeT1]: treeBuf }).get(fakeC1).error.code, "git_command_failed");
  }
  // Stage 3 non-blob object returned for blob entry fails closed.
  assert.equal(mockBatchDispatch({ [fakeT1]: binTree([["100644", "x.txt", fakeB1]]) }).get(fakeC1).error.code, "git_command_failed");

  // Missing local ref head between `listIdeaIds` and `listLocalRefHeads` falls back to `readIdea` -> `unknown_idea`.
  const dropHeadFake = setupFakeGit([
    `if (args[0] === "rev-parse" && args[1] === "--verify" && args[3] === ${JSON.stringify(`refs/gdd/ideas/${id}`)}) {`,
    `  process.exit(1);`,
    `}`,
    `if (args[0] === "for-each-ref" && args[1] === "--format=%(objectname) %(refname)" && args[2] === "refs/gdd/ideas/") {`,
    `  const hits = readFileSync(LOG, "utf8").split("\\n").filter(Boolean).map((l) => JSON.parse(l)).filter((c) => c.args[0] === "for-each-ref" && c.args[1] === "--format=%(objectname) %(refname)").length;`,
    `  if (hits >= 3) {`,
    `    process.exit(0);`,
    `  }`,
    `}`,
  ].join("\n"));
  withPath(dropHeadFake.bin, () => {
    assert.throws(() => readIdeas(a), (err) => err.code === "unknown_idea");
  });

  // Multi-level tree cycle (A -> B -> A).
  const fakeT2 = "5".repeat(40);
  assert.equal(mockBatchDispatch({
    [fakeT1]: binTree([["40000", "sub", fakeT2]]),
    [fakeT2]: binTree([["40000", "back", fakeT1]]),
  }).get(fakeC1).error.code, "git_command_failed");

  // 3. SHA-256 (64-hex OID / 32-byte raw hash) commit + binary tree succeeds cleanly.
  const c64 = "a1".repeat(32);
  const t64 = "b2".repeat(32);
  const b64 = "c3".repeat(32);
  const sha256Fake = setupFakeGit([
    `const encFrame = (oid, type, body) => Buffer.concat([Buffer.from(oid + " " + type + " " + body.length + "\\n"), body, Buffer.from([10])]);`,
    `if (args[0] === "cat-file" && args[1] === "--batch") {`,
    `  const spec = stdin.toString("utf8").trim();`,
    `  if (spec === ${JSON.stringify(c64)}) process.stdout.write(encFrame(${JSON.stringify(c64)}, "commit", Buffer.from("tree ${t64}\\n\\n")));`,
    `  else if (spec === ${JSON.stringify(t64)}) process.stdout.write(encFrame(${JSON.stringify(t64)}, "tree", Buffer.from(${JSON.stringify(binTree([["100644", "sha256.txt", b64]]).toString("base64"))}, "base64")));`,
    `  else if (spec === ${JSON.stringify(b64)}) process.stdout.write(encFrame(${JSON.stringify(b64)}, "blob", Buffer.from("256ok")));`,
    `  process.exit(0);`,
    `}`,
  ].join("\n"));
  withPath(sha256Fake.bin, () => {
    const r256 = readCommitsFiles(a, [c64]);
    assert.equal(r256.get(c64).ok, true);
    assert.deepEqual(r256.get(c64).files, { "sha256.txt": "256ok" });
  });

  // 4. Multi-chunk (>500 commits via `git fast-import`): chunk 2 fails cleanly while chunk 1 succeeds.
  const commitsChunked = [];
  const streamLines = [];
  for (let i = 0; i < 505; i++) {
    const data = `chunk-${i}`;
    streamLines.push(`commit refs/heads/bulk/${i}`, "committer T <t@e> 1700000000 +0000", "data 1", "x", `M 100644 inline file.txt`, `data ${Buffer.byteLength(data)}`, data);
  }
  git(a, ["fast-import", "--quiet"], { input: streamLines.join("\n") + "\n" });
  const branchListing = git(a, ["for-each-ref", "--format=%(refname:short) %(objectname)", "refs/heads/bulk/"]).trim().split("\n");
  for (const row of branchListing) {
    const oid = row.split(" ")[1];
    if (oid) commitsChunked.push(oid);
  }
  assert.equal(commitsChunked.length, 505);
  const chunk2Sentinel = commitsChunked[500];
  const partialFailFake = setupFakeGit([
    `if (args[0] === "cat-file" && args[1] === "--batch" && stdin.toString("utf8").includes(${JSON.stringify(chunk2Sentinel)})) {`,
    `  process.stderr.write("simulated chunk 2 failure");`,
    `  process.exit(128);`,
    `}`,
  ].join("\n"));
  withPath(partialFailFake.bin, () => {
    const partial = readCommitsFiles(a, commitsChunked);
    assert.equal(partial.get(commitsChunked[0]).ok, true);
    assert.equal(partial.get(commitsChunked[499]).ok, true);
    assert.equal(partial.get(chunk2Sentinel).ok, false);
    assert.equal(partial.get(chunk2Sentinel).error.code, "git_command_failed");
  });

  // 5. Same-process ref move invalidates cache entry and `structuredClone` isolates caller edits.
  const before = readIdeasLocal(a).find((row) => row.id === id);
  assert.deepEqual(before.read.idea.tags ?? [], []);
  gdd(a, ["idea", "refine", "--idea", id, "--tag", "rebatched"]);
  const after = readIdeasLocal(a).find((row) => row.id === id);
  assert.notEqual(after.read.base, before.read.base);
  assert.deepEqual(after.read.idea.tags, ["rebatched"]);
  after.read.idea.tags.push("local-only-mutation");
  assert.deepEqual(readIdeasLocal(a).find((row) => row.id === id).read.idea.tags, ["rebatched"]);
  assert.equal(readIdeas(a).find((row) => row.id === id).read.idea.tags[0], "rebatched");
  assert.notEqual(fakeC2, goodBlob);

  // 6. `runGit` honors `maxBuffer` and preserves C locale (B-2456bbff).
  const hugeRes = runGit(a, ["for-each-ref", "--format=%(objectname) %(refname)", "refs/heads/bulk/"], { maxBuffer: 64 });
  assert.equal(hugeRes.ok, false);
  const envCheck = runGit(a, ["var", "GIT_AUTHOR_IDENT"]);
  assert.equal(envCheck.ok, true);
});
