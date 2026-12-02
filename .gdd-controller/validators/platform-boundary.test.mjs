// Process designer: Rodney Willis
// Enforces the platform-adapter boundary across all production .mjs modules
// and verifies dual-target POSIX/win32 parity + Rule 17 refusals on all
// migrated entrypoints.
import { fixtureDir } from "./fixture-temp.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, closeSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, posix, relative, sep, win32 } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { listTrackedOrUnignoredFiles } from "../lib/anchors.mjs";
import { installMode, repoKind } from "../lib/bundle.mjs";
import { BUNDLE_MANIFEST_PATH, contentDigest } from "../lib/contract.mjs";
import { fingerprint, renameWithRetry, writeJsonAtomic, writeTextAtomic } from "../lib/core.mjs";
import { lex } from "../lib/declarations.mjs";
import {
  legacySummaries,
  nativeUpgradeInputs,
  parseLegacyVitest,
  recoverLegacyVitest,
  retainedBundle,
  retainedBundleBlobs,
} from "../lib/legacy-vitest.mjs";
import { resolveWindowsCommand, windowsBash } from "../lib/models.mjs";
import { nativeLeaf, nativeVitestPlan } from "../lib/native-vitest.mjs";
import { createPlatformAdapter, hostPlatformAdapter } from "../lib/platform.mjs";
import { accountForPath, reversalPlan } from "../lib/reversal.mjs";
import { publishLock, readLockOwner } from "../lib/sessions.mjs";
import { testInputSnapshot } from "../lib/test-reruns.mjs";
import { resolveSuiteCacheDir } from "../lib/testruns.mjs";
import { PlatformUnsupported, reviewPermissions } from "../scripts/certify-permissions.mjs";

const repoRoot = fileURLToPath(new URL("../..", import.meta.url));

const EXCLUDED_DIRS = new Set(["node_modules", ".git", "test", "test-support", "fixtures", "client"]);
const ALLOWED_RAW_PLATFORM_FILES = new Set([".gdd-controller/lib/platform.mjs"]);

function isExcludedModuleFile(name) {
  return name.endsWith(".test.mjs") || name.endsWith("-fixture.mjs") || name.startsWith("fixture-");
}

function walkProductionModules(rootDir, baseDir, out = []) {
  let entries;
  try {
    entries = readdirSync(rootDir, { withFileTypes: true });
  } catch (error) {
    if (error?.code === "ENOENT") return out;
    throw error;
  }
  for (const entry of entries) {
    const fullPath = join(rootDir, entry.name);
    if (entry.isDirectory()) {
      if (!EXCLUDED_DIRS.has(entry.name)) {
        walkProductionModules(fullPath, baseDir, out);
      }
      continue;
    }
    if (!entry.isFile() || !entry.name.endsWith(".mjs") || isExcludedModuleFile(entry.name)) continue;
    const rel = relative(baseDir, fullPath).split(sep).join("/");
    out.push({ file: rel, fullPath });
  }
  return out;
}

/**
 * Scan in-memory `{ file, source }` module records across all bytes (including
 * NUL bytes in string literals) for adjacent `process` `.` `platform` or
 * `process` `?.` `platform` tokens outside `ALLOWED_RAW_PLATFORM_FILES`.
 */
export function scanRawPlatformReferences(entries) {
  const violations = [];
  for (const { file, source } of entries) {
    const normalized = String(file).replaceAll("\\", "/");
    if (ALLOWED_RAW_PLATFORM_FILES.has(normalized)) continue;
    const scan = lex(source);
    if (!scan.ok) {
      violations.push({ file: normalized, line: 1, reason: `lex_failed: ${scan.message}` });
      continue;
    }
    const tokens = [
      ...scan.idents.map((item) => ({ kind: "id", value: item.name, pos: item.pos })),
      ...scan.puncts.map((item) => ({ kind: "punct", value: item.char, pos: item.pos })),
    ].sort((a, b) => a.pos - b.pos);
    for (let i = 0; i + 2 < tokens.length; i += 1) {
      const t0 = tokens[i];
      const t1 = tokens[i + 1];
      const t2 = tokens[i + 2];
      const t3 = tokens[i + 3];
      const directDot = t0.kind === "id" && t0.value === "process"
        && t1.kind === "punct" && t1.value === "."
        && t2.kind === "id" && t2.value === "platform";
      const optionalDot = t0.kind === "id" && t0.value === "process"
        && t1.kind === "punct" && t1.value === "?"
        && t2.kind === "punct" && t2.value === "."
        && t3?.kind === "id" && t3.value === "platform";
      if (directDot || optionalDot) {
        const line = source.slice(0, t0.pos).split("\n").length;
        violations.push({ file: normalized, line, reason: "raw_process_platform" });
      }
    }
  }
  return violations;
}

function collectRepoProductionModules(baseRoot) {
  const collected = [];
  for (const dirName of [".gdd-controller", ".gdd-app"]) {
    walkProductionModules(join(baseRoot, dirName), baseRoot, collected);
  }
  collected.sort((a, b) => a.file.localeCompare(b.file));
  return collected.map(({ file, fullPath }) => ({
    file,
    source: readFileSync(fullPath, "utf8"),
  }));
}

function initGitRepo(dir, files = {}) {
  const execPaths = [];
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(dir, rel);
    mkdirSync(dirname(abs), { recursive: true });
    if (typeof content === "object" && content !== null && content.mode !== undefined) {
      writeFileSync(abs, content.body ?? "");
      chmodSync(abs, content.mode);
      if ((content.mode & 0o111) !== 0) {
        execPaths.push(rel.replaceAll("\\", "/"));
      }
    } else {
      writeFileSync(abs, content);
    }
  }
  const commands = [
    ["init", "-q"],
    ["config", "user.name", "Tester"],
    ["config", "user.email", "tester@example.com"],
    ["config", "commit.gpgsign", "false"],
    ["config", "core.autocrlf", "false"],
    ["add", "-A"],
    ...execPaths.map((rel) => ["update-index", "--chmod=+x", rel]),
    ["commit", "-qm", "init"],
  ];
  for (const args of commands) {
    const res = spawnSync("git", ["-C", dir, ...args], { encoding: "utf8" });
    assert.equal(res.status, 0, res.stderr || res.stdout);
  }
}

function expectInvalidValue(fn, label) {
  assert.throws(fn, (err) => err?.code === "invalid_value", `${label} must refuse invalid_value`);
}

// verifies: B-e66944f0
test("platform boundary: .gdd-controller/lib/platform.mjs is the sole production .mjs module referencing process.platform", () => {
  const modules = collectRepoProductionModules(repoRoot);
  assert.ok(modules.some((m) => m.file === ".gdd-controller/lib/platform.mjs"), "must scan platform.mjs");
  assert.ok(modules.some((m) => m.file === ".gdd-controller/lib/core.mjs"), "must scan core.mjs despite NUL bytes");
  if (repoKind(repoRoot).kind === "process_source") {
    assert.ok(modules.some((m) => m.file.startsWith(".gdd-app/")), "process_source must also scan .gdd-app/");
  }
  const violations = scanRawPlatformReferences(modules);
  assert.deepEqual(
    violations,
    [],
    `Unexpected raw process.platform references:\n${violations.map((v) => `  ${v.file}:${v.line} (${v.reason})`).join("\n")}`,
  );
});

// verifies: B-e66944f0
test("Rule 17: platform boundary scanner detects raw process.platform (even after NUL bytes), ignores comments/strings/exclusions, and fails closed on syntax errors", () => {
  const root = fixtureDir("gdd-platform-boundary-");
  mkdirSync(join(root, ".gdd-controller/lib"), { recursive: true });
  mkdirSync(join(root, ".gdd-controller/fixtures"), { recursive: true });
  mkdirSync(join(root, ".gdd-controller/test"), { recursive: true });
  mkdirSync(join(root, ".gdd-app/lib"), { recursive: true });
  mkdirSync(join(root, ".gdd-app/client"), { recursive: true });

  writeFileSync(join(root, ".gdd-controller/lib/platform.mjs"), "export const host = () => process.platform;\n");
  writeFileSync(join(root, ".gdd-controller/lib/safe.mjs"), "// process.platform\nexport const label = 'process.platform';\n");
  writeFileSync(join(root, ".gdd-controller/lib/with-nul.mjs"), "export const sep = '\x00';\nexport const bad = () => process.platform;\n");
  writeFileSync(join(root, ".gdd-app/lib/optional.mjs"), "export const p = process?.platform;\n");
  writeFileSync(join(root, ".gdd-controller/lib/ignored.test.mjs"), "export const x = process.platform;\n");
  writeFileSync(join(root, ".gdd-controller/lib/helper-fixture.mjs"), "export const x = process.platform;\n");
  writeFileSync(join(root, ".gdd-controller/lib/fixture-helper.mjs"), "export const x = process.platform;\n");
  writeFileSync(join(root, ".gdd-controller/fixtures/f.mjs"), "export const x = process.platform;\n");
  writeFileSync(join(root, ".gdd-controller/test/t.mjs"), "export const x = process.platform;\n");
  writeFileSync(join(root, ".gdd-app/client/browser.mjs"), "export const x = process.platform;\n");

  const modules = collectRepoProductionModules(root);
  assert.deepEqual(
    modules.map((m) => m.file),
    [
      ".gdd-app/lib/optional.mjs",
      ".gdd-controller/lib/platform.mjs",
      ".gdd-controller/lib/safe.mjs",
      ".gdd-controller/lib/with-nul.mjs",
    ],
  );
  const violations = scanRawPlatformReferences(modules);
  assert.deepEqual(violations, [
    { file: ".gdd-app/lib/optional.mjs", line: 1, reason: "raw_process_platform" },
    { file: ".gdd-controller/lib/with-nul.mjs", line: 2, reason: "raw_process_platform" },
  ]);

  // Closed-set fail-closed on malformed JS input
  const badSyntax = scanRawPlatformReferences([{ file: ".gdd-controller/lib/broken.mjs", source: "const s = 'unterminated" }]);
  assert.equal(badSyntax.length, 1);
  assert.equal(badSyntax[0].file, ".gdd-controller/lib/broken.mjs");
  assert.match(badSyntax[0].reason, /^lex_failed:/);
});

// verifies: B-e66944f0
test("core.mjs: renameWithRetry, writeJsonAtomic, and writeTextAtomic support dual-target adapters and refuse invalid_value upfront", () => {
  const dir = fixtureDir("gdd-core-adapter-");
  for (const platform of ["posix", "win32"]) {
    const src = join(dir, `src-${platform}.txt`);
    const dst = join(dir, `dst-${platform}.txt`);
    writeFileSync(src, "hello");
    renameWithRetry(src, dst, { platform });
    assert.equal(readFileSync(dst, "utf8"), "hello");

    const jsonPath = join(dir, `data-${platform}.json`);
    writeJsonAtomic(jsonPath, { platform }, { platform });
    assert.deepEqual(JSON.parse(readFileSync(jsonPath, "utf8")), { platform });

    const textPath = join(dir, `text-${platform}.txt`);
    writeTextAtomic(textPath, `ok-${platform}`, { platform });
    assert.equal(readFileSync(textPath, "utf8"), `ok-${platform}`);

    assert.throws(
      () => renameWithRetry(join(dir, "missing"), join(dir, "never"), { platform }),
      (err) => err?.code === "ENOENT",
    );
  }

  // Dual-target EPERM/EBUSY retry branch coverage
  for (const code of ["EPERM", "EBUSY"]) {
    let posixCalls = 0;
    assert.throws(
      () => renameWithRetry("a", "b", {
        platform: "posix",
        rename: () => {
          posixCalls += 1;
          throw Object.assign(new Error("locked"), { code });
        },
      }),
      (err) => err?.code === code,
    );
    assert.equal(posixCalls, 1, `posix must not retry ${code}`);

    let winCalls = 0;
    renameWithRetry("a", "b", {
      platform: "win32",
      rename: () => {
        winCalls += 1;
        if (winCalls < 3) throw Object.assign(new Error("locked"), { code });
      },
    });
    assert.equal(winCalls, 3, `win32 must retry ${code} until success`);

    let exhaustedCalls = 0;
    assert.throws(
      () => renameWithRetry("a", "b", {
        platform: "win32",
        rename: () => {
          exhaustedCalls += 1;
          throw Object.assign(new Error("still locked"), { code });
        },
      }),
      (err) => err?.code === code,
    );
    assert.equal(exhaustedCalls, 7, `win32 must attempt 1 initial + 6 retries for ${code}`);
  }

  const neverCreated = join(dir, "never-created-dir", "file.json");
  const posixAdapter = createPlatformAdapter("posix");
  for (const bad of [null, [], { platform: "bogus" }, { adapter: null }, { platform: "win32", adapter: posixAdapter }, { platform: "posix", rename: "nope" }]) {
    expectInvalidValue(() => renameWithRetry(join(dir, "a"), join(dir, "b"), bad), "renameWithRetry");
    expectInvalidValue(() => writeJsonAtomic(neverCreated, { a: 1 }, bad), "writeJsonAtomic");
    expectInvalidValue(() => writeTextAtomic(neverCreated, "x", bad), "writeTextAtomic");
  }
});

// verifies: B-09631020, B-e66944f0
test("models.mjs: resolveWindowsCommand and windowsBash honor hostAdapter and refuse invalid_value ahead of early returns", () => {
  const files = new Set([
    "/mock/bin/git.exe",
    "/mock/bin/shcli",
    "/mock/Git/cmd/git.exe",
    "/mock/Git/bin/bash.exe",
    "D:\\Tools\\git.exe",
    "D:\\Tools\\shcli",
    "D:\\Tools\\Git\\cmd\\git.exe",
    "D:\\Tools\\Git\\bin\\bash.exe",
  ]);
  const heads = {
    "/mock/bin/shcli": "#!/bin/sh\n",
    "D:\\Tools\\shcli": "#!/bin/sh\n",
  };
  const isFile = (p) => files.has(p);
  const readHead = (p) => heads[p] ?? "";

  const posixHost = createPlatformAdapter("linux");
  const winHost = createPlatformAdapter("win32");

  // POSIX hostAdapter resolves POSIX-style mock PATH entries on win32 target
  assert.deepEqual(
    resolveWindowsCommand("git", { PATH: "/mock/bin" }, { platform: "win32", hostAdapter: posixHost, isFile, readHead }),
    { file: "/mock/bin/git.exe", prefix: [] },
  );
  assert.deepEqual(
    resolveWindowsCommand("shcli", { PATH: "/mock/bin;/mock/Git/cmd" }, { platform: "win32", hostAdapter: posixHost, isFile, readHead }),
    { file: "/mock/Git/bin/bash.exe", prefix: ["/mock/bin/shcli"] },
  );

  // win32 hostAdapter uses win32.join even on a POSIX machine
  assert.deepEqual(
    resolveWindowsCommand("git", { PATH: "/mock/bin" }, { platform: "win32", hostAdapter: winHost, isFile, readHead }),
    { file: "git", prefix: [] },
  );
  assert.deepEqual(
    resolveWindowsCommand("shcli", { PATH: "D:\\Tools;D:\\Tools\\Git\\cmd" }, { platform: "win32", hostAdapter: winHost, isFile, readHead }),
    { file: "D:\\Tools\\Git\\bin\\bash.exe", prefix: ["D:\\Tools\\shcli"] },
  );
  assert.equal(
    windowsBash({ PATH: "/mock/Git/cmd" }, isFile, "run_failed", winHost, posixHost),
    "/mock/Git/bin/bash.exe",
  );

  // Invalid hostAdapter refuses BEFORE posix early return
  for (const badHost of [null, undefined, "", "bogus", 42]) {
    expectInvalidValue(
      () => resolveWindowsCommand("git", { PATH: "/mock/bin" }, { platform: "posix", hostAdapter: badHost }),
      `resolveWindowsCommand hostAdapter=${String(badHost)}`,
    );
    expectInvalidValue(
      () => winHost.resolveCommand("bash", { env: {}, isFile: () => false, hostAdapter: badHost }),
      `win32.resolveCommand(bash, empty env) hostAdapter=${String(badHost)}`,
    );
    expectInvalidValue(
      () => winHost.resolveCommand("git", { env: { PATH: "D:\\Tools" }, isFile: () => false, hostAdapter: badHost }),
      `win32.resolveCommand(git) hostAdapter=${String(badHost)}`,
    );
    expectInvalidValue(
      () => windowsBash({ PATH: "/mock/Git/cmd" }, isFile, "run_failed", winHost, badHost),
      `windowsBash hostAdapter=${String(badHost)}`,
    );
  }
  for (const badOpts of [null, [], "win32", 42]) {
    expectInvalidValue(() => winHost.resolveCommand("git", badOpts), `win32.resolveCommand options=${String(badOpts)}`);
  }
  for (const badAdapter of [null, "", false, 0, "bogus", 42]) {
    expectInvalidValue(() => windowsBash({ PATH: "/mock/Git/cmd" }, isFile, "run_failed", badAdapter), `windowsBash adapter=${String(badAdapter)}`);
  }
});

// verifies: B-98fdb2ff, B-e66944f0
test("anchors.mjs: listTrackedOrUnignoredFiles supports dual-target adapters and refuses invalid_value upfront", () => {
  const dir = fixtureDir("gdd-anchors-list-");
  const realTarget = join(dir, "real-dir");
  mkdirSync(realTarget);
  writeFileSync(join(realTarget, "inside.mjs"), "export const x = 1;\n");
  initGitRepo(dir, { "tracked.mjs": "export const a = 1;\n" });
  symlinkSync(realTarget, join(dir, "linked-dir"), process.platform === "win32" ? "junction" : "dir");
  writeFileSync(join(dir, "untracked.mjs"), "export const b = 2;\n");

  const posixList = listTrackedOrUnignoredFiles(dir, [], { platform: "posix" });
  const winList = listTrackedOrUnignoredFiles(dir, [], { platform: "win32" });
  assert.ok(posixList.includes("tracked.mjs") && posixList.includes("untracked.mjs"));
  assert.ok(winList.includes("tracked.mjs") && winList.includes("untracked.mjs"));
  assert.ok(winList.includes("linked-dir"), "win32 branch records directory link");

  for (const bad of [null, [], { platform: "bogus" }, { adapter: null }]) {
    expectInvalidValue(() => listTrackedOrUnignoredFiles(join(dir, "nonexistent"), [], bad), "listTrackedOrUnignoredFiles");
  }
});

// verifies: B-44f4bf1c, B-6bf0f408, B-4062f738, B-992e7c48, B-e66944f0
test("sessions.mjs: publishLock and readLockOwner accept dual-target adapters and refuse invalid_value upfront", () => {
  const dir = fixtureDir("gdd-sessions-lock-");
  for (const platform of ["posix", "win32"]) {
    const lockPath = join(dir, `lock-${platform}`);
    const fd = publishLock(lockPath, "12345\n", { platform });
    try {
      const owner = readLockOwner(lockPath, Date.now(), { platform });
      assert.equal(owner.state, "owned");
      assert.equal(owner.pid, 12345);
    } finally {
      closeSync(fd);
    }
    assert.deepEqual(readLockOwner(join(dir, `missing-${platform}`), Date.now(), { platform }), { state: "released" });
  }
  // Dual-target EPERM/EBUSY NTFS delete-pending lock mapping
  for (const code of ["EPERM", "EBUSY"]) {
    const busyLink = () => {
      throw Object.assign(new Error(`lock ${code}`), { code });
    };
    assert.throws(
      () => publishLock(join(dir, `ntfs-${code}`), "1\n", { platform: "win32", link: busyLink }),
      (err) => err?.code === "EEXIST",
      `win32 publishLock must map ${code} to EEXIST`,
    );
    assert.throws(
      () => publishLock(join(dir, `posix-${code}`), "1\n", { platform: "posix", link: busyLink }),
      (err) => err?.code === code,
      `posix publishLock must rethrow ${code}`,
    );

    const busyOpen = () => {
      throw Object.assign(new Error(`open ${code}`), { code });
    };
    assert.deepEqual(
      readLockOwner(join(dir, `ntfs-read-${code}`), Date.now(), { platform: "win32", open: busyOpen }),
      { state: "unwritten" },
    );
    assert.throws(
      () => readLockOwner(join(dir, `posix-read-${code}`), Date.now(), { platform: "posix", open: busyOpen }),
      (err) => err?.code === code,
    );
  }

  for (const bad of [null, [], { platform: "bogus" }, { adapter: null }, { platform: "posix", link: "bad" }]) {
    expectInvalidValue(() => publishLock(join(dir, "bad"), "1\n", bad), "publishLock");
  }
  for (const bad of [null, [], { platform: "bogus" }, { adapter: null }, { platform: "posix", open: "bad" }]) {
    expectInvalidValue(() => readLockOwner(join(dir, "bad"), Date.now(), bad), "readLockOwner");
  }
});

// verifies: B-ab891db2, B-00a55e0b, B-e66944f0
test("reversal.mjs: accountForPath and reversalPlan route executable-bit checks through adapter and validate options upfront", () => {
  const fakeGit = {
    entryAt: () => ({ unknown: false, absent: false, objectType: "blob", mode: "100644", oid: "deadbeef" }),
    hashFile: () => "deadbeef",
  };
  const target = { path: "script.sh", gitPath: "script.sh", full: "/tmp/script.sh", exists: true, diskMode: 0o100755 };
  assert.match(accountForPath(fakeGit, target, { platform: "posix" }), /executable bit/);
  assert.equal(accountForPath(fakeGit, target, { platform: "win32" }), null);

  for (const bad of [null, [], { platform: "bogus" }, { adapter: null }]) {
    expectInvalidValue(() => accountForPath(fakeGit, { ...target, exists: false }, bad), "accountForPath");
    // reversalPlan with zero recorded changes would ordinarily decline early; bad options must fail BEFORE decline
    expectInvalidValue(() => reversalPlan({ workspace: "/nonexistent" }, { goalId: "GOAL-1", graph: { nodes: [] }, goal: {} }, bad), "reversalPlan");
  }

  // Real git repo with execute bit mismatch on disk
  const repo = fixtureDir("gdd-reversal-mode-");
  initGitRepo(repo, { "run.sh": { body: "#!/bin/sh\n", mode: 0o644 } });
  chmodSync(join(repo, "run.sh"), 0o755);
  const head = spawnSync("git", ["-C", repo, "rev-parse", "HEAD"], { encoding: "utf8" }).stdout.trim();
  const tx = {
    goalId: "GOAL-2026-11-test",
    goal: { base_commit: head },
    graph: {
      nodes: [{ id: "SRC-0001", type: "source_change", status: "active", attributes: { paths: ["run.sh"] } }],
    },
  };
  const posixPlan = reversalPlan({ workspace: repo }, tx, { platform: "posix" });
  const winPlan = reversalPlan({ workspace: repo }, tx, { platform: "win32" });
  if (process.platform !== "win32") {
    assert.equal(posixPlan.refusal?.code, "working_tree_dirty");
    assert.match(posixPlan.refusal?.message, /executable bit/);
  }
  assert.equal(winPlan.refusal, undefined, JSON.stringify(winPlan));
});

// verifies: B-a5f20cf6, B-e5cfcea3, B-a3a1a8a4, B-e66944f0
test("test-reruns.mjs: testInputSnapshot supports dual-target adapters and refuses invalid_value before git or catch", () => {
  const dir = fixtureDir("gdd-reruns-adapter-");
  const target = join(dir, "target");
  mkdirSync(target);
  writeFileSync(join(target, "a.mjs"), "export const a = 1;\n");
  initGitRepo(dir, { "b.mjs": "export const b = 2;\n" });
  symlinkSync(target, join(dir, "link-dir"), process.platform === "win32" ? "junction" : "dir");

  const posixSnap = testInputSnapshot(dir, () => false, null, { platform: "posix" });
  const winSnap = testInputSnapshot(dir, () => false, null, { platform: "win32" });
  assert.ok(posixSnap?.files && "b.mjs" in posixSnap.files);
  assert.ok(winSnap?.files && "b.mjs" in winSnap.files);
  assert.ok("link-dir" in winSnap.files, "win32 snapshot collapses directory link");

  for (const bad of [null, [], { platform: "bogus" }, { adapter: null }]) {
    expectInvalidValue(() => testInputSnapshot(join(dir, "missing"), () => false, null, bad), "testInputSnapshot");
  }
});

// verifies: B-a5f20cf6, B-93c406a3, B-e66944f0
test("legacy-vitest.mjs: dual-target adapter behavior across retainedBundleBlobs, legacySummaries, parseLegacyVitest, nativeUpgradeInputs, and recoverLegacyVitest", () => {
  const repo = fixtureDir("gdd-legacy-vitest-");
  initGitRepo(repo, { ".gdd-controller/scripts/certify.sh": { body: "#!/bin/sh\n", mode: 0o644 } });
  const owns = (p) => p.startsWith(".gdd-controller/");

  // On POSIX, 100644 when installMode expects 100755 throws; on win32 it is tolerated
  if (process.platform !== "win32") {
    assert.throws(() => retainedBundleBlobs(repo, "HEAD", owns, { platform: "posix" }), /unsupported bundle tree entry/);
  }
  const winBlobs = retainedBundleBlobs(repo, "HEAD", owns, { platform: "win32" });
  assert.equal(winBlobs.length, 1);

  // legacySummaries backslash normalization on win32 vs strict equality on posix
  const pkgDir = join(repo, "pkg");
  mkdirSync(pkgDir, { recursive: true });
  const winPlan = [{ id: "leaf-1", cwd: "pkg" }];
  const winStdout = [
    ` RUN  v4.0.0 ${join(repo, "pkg").replaceAll("/", "\\")}`,
    " Test Files  1 passed (1)",
    "      Tests  1 passed (1)",
    "   Start at  10:00:00",
    "   Duration  10ms",
  ].join("\n");
  assert.equal(legacySummaries(repo, winStdout, winPlan, { platform: "win32" }).length, 1);
  if (!join(repo, "pkg").includes("\\")) {
    assert.throws(() => legacySummaries(repo, winStdout, winPlan, { platform: "posix" }), /directory differs/);
  }

  const winLogStderr = [
    "⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯",
    " FAIL  a.test.mjs > failing case",
  ].join("\n");
  const failPlan = [{ id: "leaf-1", cwd: "pkg" }];
  const failStdout = [
    ` RUN  v4.0.0 ${join(repo, "pkg").replaceAll("/", "\\")}`,
    " Test Files  1 failed (1)",
    "      Tests  1 failed (1)",
    "   Start at  10:00:00",
    "   Duration  10ms",
  ].join("\n");
  const parsedWin = parseLegacyVitest(repo, `${failStdout}\n# stderr\n${winLogStderr}`, failPlan, ["pkg/a.test.mjs"], { platform: "win32" });
  assert.equal(parsedWin.tests.length, 1);
  if (!join(repo, "pkg").includes("\\")) {
    assert.throws(
      () => parseLegacyVitest(repo, `${failStdout}\n# stderr\n${winLogStderr}`, failPlan, ["pkg/a.test.mjs"], { platform: "posix" }),
      /directory differs/,
    );
  }

  // retainedBundle mode hashing on win32 (0o100666) vs posix (0o100000 + installMode(path))
  const bundleRepo = fixtureDir("gdd-retained-bundle-");
  const scriptBytes = Buffer.from("#!/bin/sh\necho ok\n", "utf8");
  const libBytes = Buffer.from("export const ok = true;\n", "utf8");
  const inventoryBytes = Buffer.from(JSON.stringify([
    ".gdd-controller/lib/a.mjs",
    ".gdd-controller/manifests/bundle-files.json",
    ".gdd-controller/scripts/certify.sh",
  ]));
  const shippedMap = {
    ".gdd-controller/lib/a.mjs": libBytes,
    ".gdd-controller/manifests/bundle-files.json": inventoryBytes,
    ".gdd-controller/scripts/certify.sh": scriptBytes,
  };
  const manifest = {
    schema_version: "1.0",
    name: "gdd",
    version: "12.0.0",
    source_commit: "a".repeat(40),
    source_dirty: false,
    content_digest: { algorithm: "sha256", value: contentDigest(shippedMap) },
    contract_digest: "b".repeat(64),
    previous_version: "11.0.0",
    contract_diff: { required_bump: "minor", added: [], removed: [], changed: [] },
  };
  initGitRepo(bundleRepo, {
    ".gdd-controller/lib/a.mjs": { body: libBytes, mode: 0o644 },
    ".gdd-controller/scripts/certify.sh": { body: scriptBytes, mode: 0o755 },
    ".gdd-controller/manifests/bundle-files.json": { body: inventoryBytes, mode: 0o644 },
    [`.gdd-controller/${BUNDLE_MANIFEST_PATH}`]: { body: JSON.stringify(manifest), mode: 0o644 },
  });
  const winRetained = retainedBundle(bundleRepo, "HEAD", owns, { platform: "win32" });
  const posixRetained = retainedBundle(bundleRepo, "HEAD", owns, { platform: "posix" });
  assert.equal(
    winRetained.inputs[".gdd-controller/scripts/certify.sh"],
    fingerprint([0o100666, 0o100666, ".gdd-controller/scripts/certify.sh", scriptBytes.toString("base64")]),
  );
  assert.equal(
    posixRetained.inputs[".gdd-controller/scripts/certify.sh"],
    fingerprint([0o100000 + installMode(".gdd-controller/scripts/certify.sh"), 0o100000 + installMode(".gdd-controller/scripts/certify.sh"), ".gdd-controller/scripts/certify.sh", scriptBytes.toString("base64")]),
  );
  assert.notEqual(
    winRetained.inputs[".gdd-controller/scripts/certify.sh"],
    posixRetained.inputs[".gdd-controller/scripts/certify.sh"],
  );

  // Upfront invalid_value checks ahead of early returns & catch blocks
  for (const bad of [null, [], { platform: "bogus" }, { adapter: null }]) {
    expectInvalidValue(() => retainedBundleBlobs(repo, "HEAD", owns, bad), "retainedBundleBlobs");
    expectInvalidValue(() => retainedBundle(bundleRepo, "HEAD", owns, bad), "retainedBundle");
    expectInvalidValue(() => legacySummaries(repo, "", [], bad), "legacySummaries");
    expectInvalidValue(() => parseLegacyVitest(repo, "bad", [], [], bad), "parseLegacyVitest");
    expectInvalidValue(() => nativeUpgradeInputs(repo, { inputs: null }, null, "HEAD", bad), "nativeUpgradeInputs");
    expectInvalidValue(() => recoverLegacyVitest(repo, {}, null, () => false, bad), "recoverLegacyVitest");
  }
});

// verifies: B-a5f20cf6, B-e66944f0
test("native-vitest.mjs: nativeLeaf and nativeVitestPlan support dual-target backslash normalization and refuse invalid_value upfront", () => {
  const ws = fixtureDir("gdd-native-vitest-");
  const vitestDir = join(ws, "node_modules", "vitest");
  mkdirSync(vitestDir, { recursive: true });
  writeFileSync(join(vitestDir, "package.json"), JSON.stringify({ name: "vitest", version: "4.0.0" }));
  writeFileSync(join(vitestDir, "vitest.mjs"), "// vitest\n");

  const words = ["node", "node_modules\\vitest\\vitest.mjs", "run"];
  assert.equal(nativeLeaf(ws, words, { platform: "posix" }), null);
  const winLeaf = nativeLeaf(ws, words, { platform: "win32" });
  assert.ok(winLeaf);
  assert.deepEqual(winLeaf.args, ["run"]);

  const cmd = "node 'node_modules\\vitest\\vitest.mjs' run";
  assert.equal(nativeVitestPlan(ws, cmd, { platform: "posix" }), null);
  const winPlan = nativeVitestPlan(ws, cmd, { platform: "win32" });
  assert.equal(winPlan?.length, 1);

  writeFileSync(join(ws, "package.json"), JSON.stringify({ name: "pkg", scripts: { test: cmd } }));
  assert.equal(nativeVitestPlan(ws, "npm test", { platform: "posix" }), null);
  assert.equal(nativeVitestPlan(ws, "npm test", { platform: "win32" })?.length, 1);

  for (const bad of [null, [], { platform: "bogus" }, { adapter: null }]) {
    expectInvalidValue(() => nativeLeaf(ws, words, bad), "nativeLeaf");
    expectInvalidValue(() => nativeVitestPlan(ws, "broken &&", bad), "nativeVitestPlan");
  }
});

// verifies: B-4f4fdb6e, B-e66944f0
test("testruns.mjs: resolveSuiteCacheDir honors hostPlatform across darwin/linux/win32 and refuses invalid_value", () => {
  const existingPosix = fixtureDir("gdd-cache-probe-");
  const baseOpts = {
    platform: "darwin",
    win32Mode: false,
    pathApi: posix,
    realpath: (p) => p,
    stat: () => ({ isDirectory: () => true, isSymbolicLink: () => false }),
    cacheName: "gdd-node-compile-cache-1",
  };
  const matchProbe = resolveSuiteCacheDir({}, { ...baseOpts, hostPlatform: "darwin", probeHomedir: () => "/Users/test" });
  assert.equal(matchProbe?.cacheDir, "/Users/test/Library/Caches/gdd-node-compile-cache-1");
  const mismatchProbe = resolveSuiteCacheDir({}, { ...baseOpts, hostPlatform: "linux", probeHomedir: undefined });
  assert.equal(mismatchProbe, null);

  const host = hostPlatformAdapter();
  const hostPathApi = host.kind === "win32" ? win32 : posix;
  const matchRealHome = resolveSuiteCacheDir({}, {
    platform: host.hostPlatform,
    hostPlatform: host.hostPlatform,
    win32Mode: host.kind === "win32",
    pathApi: hostPathApi,
    realpath: (p) => p,
    stat: () => ({ isDirectory: () => true, isSymbolicLink: () => false }),
    cacheName: "gdd-node-compile-cache-1",
    probeHomedir: undefined,
  });
  const expectedSuffix = host.kind === "win32"
    ? "\\AppData\\Local\\gdd-node-compile-cache-1"
    : host.hostPlatform === "darwin"
      ? "/Library/Caches/gdd-node-compile-cache-1"
      : "/.cache/gdd-node-compile-cache-1";
  assert.ok(matchRealHome && matchRealHome.cacheDir.endsWith(expectedSuffix));
  const mismatchRealHome = resolveSuiteCacheDir({}, {
    platform: host.hostPlatform,
    hostPlatform: host.kind === "win32" ? "linux" : "win32",
    win32Mode: host.kind === "win32",
    pathApi: hostPathApi,
    realpath: (p) => p,
    stat: () => ({ isDirectory: () => true, isSymbolicLink: () => false }),
    cacheName: "gdd-node-compile-cache-1",
    probeHomedir: undefined,
  });
  assert.equal(mismatchRealHome, null);

  const winNoHome = resolveSuiteCacheDir({}, {
    platform: "win32",
    hostPlatform: "linux",
    win32Mode: true,
    pathApi: win32,
    realpath: (p) => p,
    stat: () => ({ isDirectory: () => true, isSymbolicLink: () => false }),
    cacheName: "gdd-node-compile-cache",
  });
  assert.equal(winNoHome, null);

  const winWithHome = resolveSuiteCacheDir({ LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local" }, {
    platform: "win32",
    hostPlatform: "win32",
    win32Mode: true,
    pathApi: win32,
    realpath: (p) => p,
    stat: () => ({ isDirectory: () => true, isSymbolicLink: () => false }),
    cacheName: "gdd-node-compile-cache",
  });
  assert.equal(winWithHome?.cacheDir, "C:\\Users\\me\\AppData\\Local\\gdd-node-compile-cache");

  for (const badOpts of [null, [], { ...baseOpts, hostPlatform: "bogus" }, { ...baseOpts, hostPlatform: "" }, { ...baseOpts, hostPlatform: undefined }, { ...baseOpts, hostPlatform: null }]) {
    expectInvalidValue(() => resolveSuiteCacheDir({ HOME: existingPosix }, badOpts), "resolveSuiteCacheDir");
  }
});

// verifies: B-f5280d54, B-e66944f0
test("certify-permissions.mjs: reviewPermissions works on darwin/linux, throws PlatformUnsupported on win32 and unsupported host platform", () => {
  const root = fixtureDir("gdd-cert-perm-");
  const ws = join(root, "ws");
  const base = join(root, "base");
  mkdirSync(ws);
  mkdirSync(base);

  if (process.platform !== "win32") {
    const out = reviewPermissions(ws, base, { platform: "linux" });
    assert.match(out, /gddreview/);
    const scratch = out.split("\n")[0];
    rmSync(scratch, { recursive: true, force: true });
  }

  // Cross-OS injectable fs hooks let POSIX profile validation run on any host OS while preserving backslash rejection.
  let removed = null;
  const simOut = reviewPermissions("/tmp/gddreview-ws", "/tmp/gddreview-base", {
    platform: "linux",
    realpath: (p) => p,
    mkdtemp: (p) => `${p}test`,
    rm: (p) => { removed = p; },
  });
  assert.match(simOut, /gddreview/);
  assert.equal(simOut.split("\n")[0], "/tmp/gddreview-base/gdd-certify-scratch-test");
  assert.equal(removed, null);

  // Overlapping scratch invokes rm hook and canonical backslash still throws unsupported canonical path form.
  let overlapRemoved = null;
  assert.throws(
    () => reviewPermissions("/tmp/gddreview-ws", "/tmp/gddreview-base", {
      platform: "linux",
      realpath: (p) => (p.includes("gdd-certify-scratch-") ? "/tmp/gddreview-ws/nested" : p),
      mkdtemp: (p) => `${p}test`,
      rm: (p) => { overlapRemoved = p; },
    }),
    /scratch overlaps reviewed repository/,
  );
  assert.equal(overlapRemoved, "/tmp/gddreview-ws/nested");

  assert.throws(
    () => reviewPermissions("/tmp/ws", "/tmp/base", {
      platform: "linux",
      realpath: () => "C:\\bad\\path",
    }),
    /unsupported canonical path form/,
  );

  assert.throws(
    () => reviewPermissions(ws, base, { platform: "win32" }),
    (err) => err instanceof PlatformUnsupported && /certifier_permissions_unsupported/.test(err.message),
  );

  for (const badOpts of [
    null, [], "win32", 42, { adapter: null }, { platform: "" }, { platform: undefined },
    { platform: "linux", realpath: "not-a-fn" },
    { platform: "linux", mkdtemp: 123 },
    { platform: "linux", rm: {} },
    { platform: "win32", realpath: "not-a-fn" },
    { platform: "win32", mkdtemp: 123 },
    { platform: "win32", rm: {} },
  ]) {
    expectInvalidValue(() => reviewPermissions(ws, base, badOpts), `reviewPermissions(${JSON.stringify(badOpts)})`);
  }

  // Dynamic process.platform fallback extracts unsupported host name via invalid_value details
  const original = Object.getOwnPropertyDescriptor(process, "platform");
  try {
    Object.defineProperty(process, "platform", { value: "bogus-os" });
    assert.throws(
      () => reviewPermissions(ws, base),
      (err) => err instanceof PlatformUnsupported && /does not support platform bogus-os/.test(err.message),
    );
  } finally {
    Object.defineProperty(process, "platform", original);
  }
});

// verifies: B-9eb0f797, B-e66944f0
test("windowsBash skips relative and dot PATH entries while preserving absolute lookup", () => {
  const winHost = createPlatformAdapter("win32");
  const files = new Set([
    "tools\\git.exe",
    "tools\\bin\\bash.exe",
    ".\\git.exe",
    ".\\bin\\bash.exe",
    "D:\\Git\\cmd\\git.exe",
    "D:\\Git\\bin\\bash.exe",
  ]);
  const isFile = (candidate) => files.has(candidate);
  assert.throws(() => windowsBash({ PATH: ".;tools" }, isFile, "run_failed", winHost, winHost), { code: "run_failed" });
  assert.equal(
    windowsBash({ PATH: ".;tools;D:\\Git\\cmd" }, isFile, "run_failed", winHost, winHost),
    "D:\\Git\\bin\\bash.exe",
  );
});
