// Process designer: Rodney Willis
// Dual-adapter contract tests verifying POSIX (darwin, linux, non-Linux POSIX)
// and Windows platform adapters on any host OS, plus Rule 17 negative checks.
import { fixtureDir } from "./fixture-temp.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join, posix, win32 } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  PLATFORM_KINDS,
  POSIX_PLATFORMS,
  createPlatformAdapter,
  hostPlatformAdapter,
  platformKind,
} from "../lib/platform.mjs";
import { WIN32_TEST_CONCURRENCY_CAP } from "../lib/platform-win32.mjs";
import { runBugReport } from "../lib/bug-report.mjs";
import { slashPath } from "../lib/core.mjs";
import { cliCommand, cliReachable, resolveRotatedLadder } from "../lib/models.mjs";
import { executableResolution } from "../lib/registration-context.mjs";
import { invokeFiles } from "../lib/registration-invocations.mjs";
import { originValue, primitive } from "../lib/registration-origins.mjs";
import { renameDirSync, syncDirectory } from "../lib/run-recovery.mjs";
import { runRungInvocation, spawnCertifier, testShell, walkLadder } from "../lib/run.mjs";
import { SHORTCUTS, shortcutDrift } from "../lib/shortcut.mjs";
import { insideRoots } from "../lib/session-sync.mjs";
import { INSTRUCTION_LIMIT_BYTES, renderSurfaces } from "../lib/surfaces.mjs";
import { preflightFileArguments, runPreVerifyChecks, runShell, testSuiteEnv } from "../lib/testruns.mjs";
import { reviewPermissions, PlatformUnsupported } from "../scripts/certify-permissions.mjs";

const processRoot = fileURLToPath(new URL("..", import.meta.url));
const repoRoot = fileURLToPath(new URL("../..", import.meta.url));

// verifies: B-737c13f0, B-65cb75dd, B-bf608c44
test("SC-0001: docs/gdd-architecture.md, rendered process_source instructions, and code-quality-policy.md enforce adapter policy without modifying constitution.md or gdd.yml", () => {
  const arch = readFileSync(join(repoRoot, "docs/gdd-architecture.md"), "utf8");
  assert.match(arch, /Normative|binding architectural requirements for `process_source`/i);
  assert.match(arch, /Multi-target adapter architecture \(binding in `process_source`\)/);
  assert.match(arch, /\.gdd-controller\/lib\/.*platform\.mjs/s);
  assert.match(arch, /windowsHide:\s*true/);

  const sourceFixture = fixtureDir("gdd-adapter-policy-src-");
  writeFileSync(join(sourceFixture, ".gdd-source.json"), JSON.stringify({ process_source: ".gdd-controller" }));
  const processSurfaces = renderSurfaces(processRoot, sourceFixture);
  const adopterSurfaces = renderSurfaces(processRoot);
  for (const rel of ["AGENTS.md", "CLAUDE.md", ".github/copilot-instructions.md"]) {
    const rendered = processSurfaces[rel];
    assert.ok(Buffer.byteLength(rendered, "utf8") <= INSTRUCTION_LIMIT_BYTES, `${rel} exceeds ${INSTRUCTION_LIMIT_BYTES} bytes`);
    assert.match(rendered, /Multi-target patterns .* MUST use an adapter contract \(`\.gdd-controller\/lib\/platform\.mjs` for OS\) .* `docs\/gdd-architecture\.md`/);
    assert.doesNotMatch(adopterSurfaces[rel], /MUST use an adapter contract/);
  }

  const policy = readFileSync(join(processRoot, "controller/code-quality-policy.md"), "utf8");
  assert.match(policy, /18\. \*\*Default to adapter-based design for multi-target execution\.\*\*[\s\S]*subordinate to Rule 5[\s\S]*product architect/);

  const constitution = readFileSync(join(processRoot, "constitution.md"), "utf8");
  assert.doesNotMatch(constitution, /adapter-based design/i);
  const workflow = readFileSync(join(repoRoot, ".github/workflows/gdd.yml"), "utf8");
  assert.match(workflow, /^\s*gdd-process:/m);
  assert.doesNotMatch(workflow, /windows-latest|macos-latest/i);
});

// verifies: B-f5280d54, B-0f0d402e, B-e66944f0
test("createPlatformAdapter accepts closed POSIX and Win32 forms, retains hostPlatform, and tracks dynamic process.platform", () => {
  assert.deepEqual(PLATFORM_KINDS, ["posix", "win32"]);
  assert.deepEqual(POSIX_PLATFORMS, ["darwin", "linux", "freebsd", "openbsd", "netbsd", "sunos", "aix"]);

  assert.equal(platformKind("win32"), "win32");
  for (const host of POSIX_PLATFORMS) {
    assert.equal(platformKind(host), "posix");
  }

  const barePosix = createPlatformAdapter("posix");
  assert.equal(barePosix.kind, "posix");
  assert.equal(barePosix.hostPlatform, "linux");
  assert.equal(barePosix.pathSep, "/");
  assert.equal(barePosix.supportsCodexReviewProfile(), true);
  assert.deepEqual(barePosix.browserCommand("http://127.0.0.1:4173"), ["xdg-open", ["http://127.0.0.1:4173"]]);

  const darwin = createPlatformAdapter("darwin");
  assert.equal(darwin.kind, "posix");
  assert.equal(darwin.hostPlatform, "darwin");
  assert.equal(darwin.supportsCodexReviewProfile(), true);
  assert.deepEqual(darwin.browserCommand("http://127.0.0.1:4173"), ["open", ["http://127.0.0.1:4173"]]);

  const freebsd = createPlatformAdapter("freebsd");
  assert.equal(freebsd.kind, "posix");
  assert.equal(freebsd.hostPlatform, "freebsd");
  assert.equal(freebsd.supportsCodexReviewProfile(), false);
  assert.deepEqual(freebsd.browserCommand("http://127.0.0.1:4173"), ["xdg-open", ["http://127.0.0.1:4173"]]);

  const win = createPlatformAdapter("win32");
  assert.equal(win.kind, "win32");
  assert.equal(win.hostPlatform, "win32");
  assert.equal(win.pathSep, "\\");
  assert.equal(win.supportsCodexReviewProfile(), false);
  assert.deepEqual(win.browserCommand("http://127.0.0.1:4173"), ["cmd", ["/c", "start", "", "http://127.0.0.1:4173"]]);

  const objPosix = createPlatformAdapter({ kind: "posix" });
  assert.equal(objPosix.kind, "posix");
  assert.equal(objPosix.hostPlatform, "linux");

  const objFreebsd = createPlatformAdapter({ hostPlatform: "freebsd" });
  assert.equal(objFreebsd.kind, "posix");
  assert.equal(objFreebsd.hostPlatform, "freebsd");

  const objBoth = createPlatformAdapter({ kind: "posix", hostPlatform: "darwin" });
  assert.equal(objBoth.kind, "posix");
  assert.equal(objBoth.hostPlatform, "darwin");

  const objWin = createPlatformAdapter({ kind: "win32", hostPlatform: "win32" });
  assert.equal(objWin.kind, "win32");
  assert.equal(objWin.hostPlatform, "win32");

  const original = Object.getOwnPropertyDescriptor(process, "platform");
  try {
    Object.defineProperty(process, "platform", { value: "win32" });
    assert.equal(hostPlatformAdapter().kind, "win32");
    assert.equal(hostPlatformAdapter().pathSep, "\\");
    assert.equal(slashPath("C:\\repo\\sub"), "C:/repo/sub");

    Object.defineProperty(process, "platform", { value: "darwin" });
    assert.equal(hostPlatformAdapter().kind, "posix");
    assert.equal(hostPlatformAdapter().hostPlatform, "darwin");
    assert.equal(hostPlatformAdapter().pathSep, "/");
    assert.equal(slashPath("/repo/odd\\name"), "/repo/odd\\name");
  } finally {
    Object.defineProperty(process, "platform", original);
  }
});

// verifies: B-e5cfcea3, B-1567e544, B-09631020, B-e66944f0
test("Rule 17: platformKind, createPlatformAdapter, detachedSpawnOptions, and migrated callers refuse unrecognized, undefined/falsy, or contradictory selectors with invalid_value", () => {
  for (const badHost of ["", "posix", "android", "cygwin", "WIN32", null, undefined, 42, {}, []]) {
    assert.throws(
      () => platformKind(badHost),
      (err) => err?.code === "invalid_value",
      `platformKind(${JSON.stringify(badHost)}) must refuse invalid_value`,
    );
  }

  for (const badTarget of [
    "",
    "android",
    "cygwin",
    "Darwin",
    "WIN32",
    {},
    [],
    null,
    undefined,
    123,
    true,
    false,
    0,
    { extra: "darwin" },
    { kind: "posix", extra: 1 },
    { kind: "posix", hostPlatform: "win32" },
    { kind: "win32", hostPlatform: "linux" },
    { kind: "unknown" },
    { hostPlatform: "posix" },
    { hostPlatform: "android" },
    { hostPlatform: undefined },
    { kind: undefined },
  ]) {
    assert.throws(
      () => createPlatformAdapter(badTarget),
      (err) => err?.code === "invalid_value",
      `createPlatformAdapter(${JSON.stringify(badTarget)}) must refuse invalid_value`,
    );
  }

  for (const adapter of [createPlatformAdapter("linux"), createPlatformAdapter("win32")]) {
    for (const badOptions of [null, "detached", 123, [], { detached: "yes" }, { windowsHide: "true" }, { windowsHide: 1 }, { windowsHide: null }]) {
      assert.throws(
        () => adapter.detachedSpawnOptions(badOptions),
        (err) => err?.code === "invalid_value",
        `${adapter.kind} detachedSpawnOptions(${JSON.stringify(badOptions)}) must refuse invalid_value`,
      );
    }
  }

  // Migrated callers refuse falsy/undefined/contradictory selectors cleanly instead of falling back
  const assigned = { entries: [{ pattern: "**/*.test.mjs", command: "node --test {files}", files: ["a.test.mjs"] }] };
  for (const badProbe of [
    { adapter: "" },
    { adapter: false },
    { adapter: 0 },
    { adapter: null },
    { adapter: undefined },
    { platform: "" },
    { platform: undefined },
    { adapter: createPlatformAdapter("win32"), platform: "linux" },
    { adapter: "darwin", platform: "win32" },
  ]) {
    assert.throws(() => testSuiteEnv({}, null, badProbe), (err) => err?.code === "invalid_value");
    assert.throws(() => runShell(process.cwd(), "true", "/dev/null", "/dev/null", {}, badProbe), (err) => err?.code === "invalid_value");
    assert.throws(() => runPreVerifyChecks(process.cwd(), [], badProbe), (err) => err?.code === "invalid_value");
  }
  for (const badArg of ["", 0, null, undefined, "android"]) {
    assert.throws(() => preflightFileArguments(process.cwd(), assigned, false, badArg), (err) => err?.code === "invalid_value");
    assert.throws(() => insideRoots(["/var/repo"], "/var/repo/sub", badArg), (err) => err?.code === "invalid_value");
  }
});

// verifies: B-e5cfcea3, B-1567e544, B-09631020, B-e66944f0
test("dual-adapter normalizePath and insideRoots enforce POSIX case-sensitivity, Windows backslash/case folding, '..' traversal rejection, and trailing-slash normalization", () => {
  const posixAdapter = createPlatformAdapter("linux");
  const winAdapter = createPlatformAdapter("win32");

  assert.equal(posixAdapter.normalizePath("/repo/odd\\file"), "/repo/odd\\file");
  assert.equal(winAdapter.normalizePath("C:\\Users\\Alice\\repo\\file.mjs"), "C:/Users/Alice/repo/file.mjs");

  assert.equal(posixAdapter.insideRoots(["/var/repo"], "/var/repo/sub"), true);
  assert.equal(posixAdapter.insideRoots(["/var/repo/"], "/var/repo"), true);
  assert.equal(posixAdapter.insideRoots(["/var/repo//"], "/var/repo//sub"), true);
  assert.equal(posixAdapter.insideRoots(["/var/repo"], "/var/repo/a/../b"), true);
  assert.equal(posixAdapter.insideRoots(["/var/repo"], "/var/repo/../other"), false);
  assert.equal(posixAdapter.insideRoots(["/var/repo"], "/var/repo/.."), false);
  assert.equal(posixAdapter.insideRoots(["/var/repo"], "/var/Repo/sub"), false);
  assert.equal(posixAdapter.insideRoots(["/var/repo"], "/var/repo-other/sub"), false);
  assert.equal(posixAdapter.insideRoots(["/var/repo"], ""), false);
  assert.equal(posixAdapter.insideRoots(["/var/repo"], null), false);

  assert.equal(winAdapter.insideRoots(["C:\\Users\\Alice\\Repo"], "c:\\users\\alice\\repo\\src"), true);
  assert.equal(winAdapter.insideRoots(["C:\\Users\\Alice\\Repo\\"], "c:\\users\\alice\\repo"), true);
  assert.equal(winAdapter.insideRoots(["C:/Users/Alice/Repo//"], "C:\\Users\\Alice\\Repo\\\\sub"), true);
  assert.equal(winAdapter.insideRoots(["C:\\Users\\Alice\\Repo"], "C:/Users/ALICE/Repo"), true);
  assert.equal(winAdapter.insideRoots(["C:\\Users\\Alice\\Repo"], "C:\\Users\\Alice\\Repo\\sub\\.."), true);
  assert.equal(winAdapter.insideRoots(["C:\\Users\\Alice\\Repo"], "C:\\Users\\Alice\\Repo\\..\\Other"), false);
  assert.equal(winAdapter.insideRoots(["C:\\Users\\Alice\\Repo"], "C:\\Users\\Alice\\Repo\\.."), false);
  assert.equal(winAdapter.insideRoots(["C:\\Users\\Alice\\Repo"], "D:\\Users\\Alice\\Repo"), false);
  assert.equal(winAdapter.insideRoots(["C:\\Users\\Alice\\Repo"], "C:\\Users\\Alice\\Repo-2"), false);

  // session-sync insideRoots accepts both adapter instances and legacy platform strings
  assert.equal(insideRoots(["C:\\Users\\Alice\\Repo\\"], "c:/users/alice/repo/sub", winAdapter), true);
  assert.equal(insideRoots(["C:\\Users\\Alice\\Repo"], "C:\\Users\\Alice\\Repo\\..\\Other", "win32"), false);
  assert.equal(insideRoots(["/var/repo/"], "/var/repo/../other", posixAdapter), false);
  assert.equal(insideRoots(["/var/repo"], "/var/Repo/sub", posixAdapter), false);
});

// verifies: B-c304a7db, B-9eb0f797, B-6f8ed47f, B-09631020, B-e66944f0
test("dual-adapter resolveCommand checks POSIX PATH executables and Win32 PATHEXT / 3-level Git bash excluding WindowsApps", () => {
  const posixAdapter = createPlatformAdapter("linux");
  const posixBin = new Set(["/usr/local/bin/codex", "/repo/local-tool"]);
  assert.equal(
    posixAdapter.resolveCommand("codex", {
      env: { PATH: "/opt/bin:/usr/local/bin" },
      isExecutable: (p) => posixBin.has(p),
    }),
    "/usr/local/bin/codex",
  );
  assert.equal(
    posixAdapter.resolveCommand("local-tool", {
      env: { PATH: "/opt/bin::/usr/bin" },
      isExecutable: (p) => p === "local-tool" || p === "./local-tool",
    }),
    "local-tool",
  );
  assert.equal(
    posixAdapter.resolveCommand("missing", {
      env: { PATH: "/usr/bin" },
      isExecutable: () => false,
    }),
    null,
  );

  const winAdapter = createPlatformAdapter("win32");
  const winFiles = new Set([
    "D:\\Tools\\node.cmd",
    "D:\\Tools\\Git\\ucrt64\\bin\\git.exe",
    "D:\\Tools\\Git\\bin\\bash.exe",
    "C:\\Users\\me\\AppData\\Local\\Microsoft\\WindowsApps\\bash.exe",
    "C:\\Windows\\System32\\bash.exe",
  ]);
  const isFile = (p) => winFiles.has(p);

  // Default PATHEXT (.COM;.EXE;.BAT;.CMD) resolves .cmd when PATHEXT is unset
  assert.equal(
    winAdapter.resolveCommand("node", {
      env: { Path: "D:\\Tools" },
      isFile,
    }),
    "D:\\Tools\\node.cmd",
  );

  // 3-level Git for Windows bash resolution
  assert.equal(
    winAdapter.resolveCommand("bash", {
      env: { PATH: "D:\\Tools\\Git\\ucrt64\\bin", SystemRoot: "C:\\Windows" },
      isFile,
    }),
    "D:\\Tools\\Git\\bin\\bash.exe",
  );

  // WindowsApps\bash.exe and System32\bash.exe are excluded and return null rather than throwing
  assert.equal(
    winAdapter.resolveCommand("bash", {
      env: {
        PATH: "C:\\Users\\me\\AppData\\Local\\Microsoft\\WindowsApps;C:\\Windows\\System32",
        SystemRoot: "C:\\Windows",
      },
      isFile,
    }),
    null,
  );
});

// verifies: B-fb64c266, B-5128306f, B-e66944f0
test("dual-adapter shellEnv and detachedSpawnOptions enforce Win32 defaults without clobbering caller overrides", () => {
  const posixAdapter = createPlatformAdapter("darwin");
  const winAdapter = createPlatformAdapter("win32");

  const baseEnv = { PATH: "/usr/bin", FOO: "bar" };
  const posixEnv = posixAdapter.shellEnv(baseEnv);
  assert.equal(posixEnv.MSYS2_ARG_CONV_EXCL, undefined);
  assert.notEqual(posixEnv, baseEnv);

  const winEnvDefault = winAdapter.shellEnv(baseEnv);
  assert.equal(winEnvDefault.MSYS2_ARG_CONV_EXCL, "*");
  assert.equal(baseEnv.MSYS2_ARG_CONV_EXCL, undefined);

  // Preserve caller override (including empty string or mixed-case key on win32)
  assert.equal(winAdapter.shellEnv({ MSYS2_ARG_CONV_EXCL: "" }).MSYS2_ARG_CONV_EXCL, "");
  assert.equal(winAdapter.shellEnv({ msys2_arg_conv_excl: "/keep" }).MSYS2_ARG_CONV_EXCL, undefined);
  assert.equal(winAdapter.shellEnv({ msys2_arg_conv_excl: "/keep" }).msys2_arg_conv_excl, "/keep");

  // detachedSpawnOptions
  assert.deepEqual(posixAdapter.detachedSpawnOptions({ detached: true, stdio: "ignore" }), { detached: true, stdio: "ignore" });
  assert.deepEqual(winAdapter.detachedSpawnOptions({ detached: true, stdio: "ignore" }), { detached: true, stdio: "ignore", windowsHide: true });
  assert.deepEqual(winAdapter.detachedSpawnOptions({ detached: true, windowsHide: false }), { detached: true, windowsHide: false });
  assert.deepEqual(winAdapter.detachedSpawnOptions({ detached: false }), { detached: false });
});

// verifies: B-406fadd1, B-5128306f, B-4f4fdb6e, B-fb64c266, B-e66944f0
test("migrated testruns helpers (preflightFileArguments, testSuiteEnv, runPreVerifyChecks) accept POSIX and Win32 adapters", () => {
  const assigned = {
    entries: [
      {
        pattern: "**/*.test.mjs",
        command: "node --test {files}",
        files: ["C:\\repo\\sub\\a.test.mjs"],
      },
    ],
  };
  assert.doesNotThrow(() => preflightFileArguments(process.cwd(), assigned, false, createPlatformAdapter("win32")));
  assert.throws(
    () => preflightFileArguments(process.cwd(), assigned, false, createPlatformAdapter("linux")),
    (err) => err?.code === "test_selection_unavailable",
  );

  const ws = realpathSync(fixtureDir("gdd-adapter-cache-"));
  const cacheRoot = realpathSync(fixtureDir("gdd-adapter-win-cache-"));
  mkdirSync(join(cacheRoot, "gdd-node-compile-cache"), { recursive: true });
  writeFileSync(join(ws, "marker.txt"), "ok\n");
  const hostPath = process.platform === "win32" ? win32 : posix;
  const winEnv = testSuiteEnv(
    { FORCE_COLOR: "1", GDD_RUN_SANDBOX: "1", gdd_run_sandbox: "workspace-write", LOCALAPPDATA: cacheRoot },
    ws,
    {
      adapter: createPlatformAdapter("win32"),
      path: hostPath,
    },
  );
  assert.equal(winEnv.FORCE_COLOR, undefined);
  assert.equal(winEnv.GDD_RUN_SANDBOX, undefined);
  assert.equal(winEnv.gdd_run_sandbox, undefined);
  assert.equal(winEnv.NODE_COMPILE_CACHE, hostPath.join(cacheRoot, "gdd-node-compile-cache"));

  const posixEnv = testSuiteEnv(
    { FORCE_COLOR: "1", GDD_RUN_SANDBOX: "1" },
    ws,
    {
      adapter: createPlatformAdapter("linux"),
      path: posix,
    },
  );
  assert.equal(posixEnv.FORCE_COLOR, undefined);
  assert.equal(posixEnv.GDD_RUN_SANDBOX, undefined);

  assert.throws(
    () => runPreVerifyChecks(ws, [{ name: "win", command: "true" }], {
      adapter: createPlatformAdapter("win32"),
      env: {},
      isFile: () => false,
    }),
    (err) => err?.code === "test_shell_unavailable",
  );
});

// verifies: B-9eb0f797, B-6f8ed47f, B-fb64c266, B-09631020, B-e66944f0
test("Slice 2 parity: run.mjs (runRungInvocation, spawnCertifier, testShell, walkLadder) executes POSIX and Win32 contracts via injected adapter", () => {
  const posixAdapter = createPlatformAdapter("darwin");
  const winAdapter = createPlatformAdapter("win32");
  const winFiles = new Set([
    "D:\\Tools\\Git\\ucrt64\\bin\\git.exe",
    "D:\\Tools\\Git\\bin\\bash.exe",
  ]);
  const isFile = (p) => winFiles.has(p);
  const winEnv = { PATH: "D:\\Tools\\Git\\ucrt64\\bin", SystemRoot: "C:\\Windows" };

  assert.deepEqual(runRungInvocation("/repo/.gdd-controller", { adapter: posixAdapter }), {
    bash: "bash",
    script: "/repo/.gdd-controller/scripts/run-rung.sh",
  });
  assert.deepEqual(runRungInvocation("C:\\repo\\.gdd-controller", { adapter: winAdapter, env: winEnv, isFile }), {
    bash: "D:\\Tools\\Git\\bin\\bash.exe",
    script: "C:/repo/.gdd-controller/scripts/run-rung.sh",
  });

  assert.deepEqual(testShell("echo ok", { adapter: posixAdapter }), { file: "/bin/sh", args: ["-c", "echo ok"] });
  assert.deepEqual(testShell("echo ok", { adapter: winAdapter, env: winEnv, isFile }), {
    file: "D:\\Tools\\Git\\bin\\bash.exe",
    args: ["-c", "echo ok"],
  });

  const spawned = [];
  const fakeSpawn = (arg1, arg2, arg3) => {
    spawned.push([arg1, arg2, arg3]);
    return { status: 0, stdout: "", stderr: "" };
  };
  spawnCertifier("certify.sh brief ws", { encoding: "utf8" }, { adapter: posixAdapter, spawn: fakeSpawn });
  spawnCertifier("certify.sh brief ws", { encoding: "utf8" }, { adapter: winAdapter, env: winEnv, isFile, spawn: fakeSpawn });
  assert.deepEqual(spawned[0], ["certify.sh brief ws", { shell: true, encoding: "utf8" }, undefined]);
  assert.deepEqual(spawned[1], ["D:\\Tools\\Git\\bin\\bash.exe", ["-c", "certify.sh brief ws"], { encoding: "utf8" }]);

  assert.throws(
    () => spawnCertifier("certify.sh brief ws", {}, { adapter: winAdapter, env: {}, isFile: () => false }),
    (err) => err?.code === "certifier_unreachable",
  );
  assert.throws(
    () => testShell("true", { adapter: winAdapter, env: {}, isFile: () => false }),
    (err) => err?.code === "test_shell_unavailable",
  );
  assert.throws(
    () => runRungInvocation("C:\\repo\\.gdd-controller", { adapter: winAdapter, env: {}, isFile: () => false }),
    (err) => err?.code === "run_failed",
  );

  const runDir = fixtureDir("gdd-adapter-walk-");
  const launched = [];
  const walked = walkLadder({
    processRoot: "C:\\repo\\.gdd-controller",
    workspace: "C:\\repo",
    rungs: [{ provider: "codex", model: "m1", reasoning: "low", reachable: true, command: "codex" }],
    sandbox: "workspace-write",
    prompt: "brief",
    timeout: null,
    dir: runDir,
    env: winEnv,
    adapter: winAdapter,
    isFile,
    launch: ({ invocation }) => {
      launched.push(invocation);
      return { status: 0 };
    },
  });
  assert.equal(walked.launched, 1);
  assert.deepEqual(launched, [{ bash: "D:\\Tools\\Git\\bin\\bash.exe", script: "C:/repo/.gdd-controller/scripts/run-rung.sh" }]);
});

// verifies: B-c304a7db, B-e66944f0
test("Slice 2 parity: models.mjs (cliCommand, cliReachable, resolveRotatedLadder) resolves POSIX and Win32 ladders via injected adapter", () => {
  const root = fixtureDir("gdd-adapter-models-");
  const bin = join(root, "bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "codex.cmd"), "");
  writeFileSync(join(bin, "claude"), "");
  chmodSync(join(bin, "claude"), 0o755);

  const posixAdapter = createPlatformAdapter("linux");
  const winAdapter = createPlatformAdapter("win32");

  assert.equal(cliCommand("codex", { Path: `"${bin}";C:\\nowhere`, pathext: ".EXE;.CMD" }, winAdapter), "codex");
  assert.equal(cliReachable("codex", { Path: bin }, winAdapter), true);
  assert.equal(cliCommand("codex", { PATH: bin }, posixAdapter), null);
  assert.equal(cliReachable("codex", { PATH: bin }, posixAdapter), false);
  assert.equal(cliCommand("claude", { PATH: bin }, posixAdapter), "claude");
  assert.equal(cliCommand("claude", { Path: bin }, posixAdapter), null);

  const ws = fixtureDir("gdd-adapter-models-ws-");
  mkdirSync(join(ws, ".gdd"), { recursive: true });
  writeFileSync(join(ws, ".gdd/models.json"), JSON.stringify({
    schema_version: "1.0",
    roles: {
      tasker: [{ provider: "claude", model: "m1", reasoning: "low" }],
      coder: [
        { provider: "codex", model: "m1", reasoning: "low" },
        { provider: "claude", model: "m2", reasoning: "low" },
      ],
      planner: [{ provider: "claude", model: "m1", reasoning: "low" }],
      advisor: [{ provider: "claude", model: "m1", reasoning: "low" }],
      certifier: [{ provider: "claude", model: "m1", reasoning: "low" }],
    },
  }));
  const winRungs = resolveRotatedLadder(processRoot, ws, "coder", null, { Path: bin }, { adapter: winAdapter }).rungs;
  assert.deepEqual(winRungs.map((r) => [r.provider, r.reachable, r.command]), [["codex", true, "codex"], ["claude", true, "claude"]]);
  const posixRungs = resolveRotatedLadder(processRoot, ws, "coder", null, { PATH: bin }, { adapter: posixAdapter }).rungs;
  assert.deepEqual(posixRungs.map((r) => [r.provider, r.reachable, r.command]), [["codex", false, null], ["claude", true, "claude"]]);
});

// verifies: B-08bf4e79, B-a3669d30, B-5128306f, B-e66944f0
test("Slice 2 parity: registration-context.mjs and registration-invocations.mjs verify POSIX and Win32 behavior via injected adapter", () => {
  const winExec = "C:\\Program Files\\nodejs\\node.exe";
  const winFiles = new Set([winExec.toLowerCase()]);
  const winAdapter = createPlatformAdapter("win32");
  const posixAdapter = createPlatformAdapter("linux");

  const winRes = executableResolution("node", "C:\\repo", { Path: "C:\\Program Files\\nodejs", pathext: ".cmd;.EXE" }, {
    adapter: winAdapter,
    execPath: winExec,
    accessSync: (p) => { if (!winFiles.has(p.toLowerCase())) throw new Error("ENOENT"); },
    statSync: (p) => ({ isFile: () => winFiles.has(p.toLowerCase()) }),
    realpathSync: (p) => p.toLowerCase() === winExec.toLowerCase() ? "c:\\program files\\nodejs\\node.exe" : p,
  });
  assert.deepEqual(winRes, { resolved: true, executable: "c:\\program files\\nodejs\\node.exe" });

  const posixRes = executableResolution("node", "/repo", { PATH: "/usr/bin" }, {
    adapter: posixAdapter,
    execPath: "/usr/bin/node",
    accessSync: (p) => { if (p !== "/usr/bin/node") throw new Error("ENOENT"); },
    statSync: (p) => ({ isFile: () => p === "/usr/bin/node" }),
    realpathSync: (p) => p,
  });
  assert.deepEqual(posixRes, { resolved: true, executable: "/usr/bin/node" });

  const reject = (missing) => originValue("Unknown", { missing });
  const winResolved = invokeFiles({ identity: "path.resolve" }, [primitive("C:\\a"), primitive("b")], reject, winAdapter);
  assert.equal(winResolved.kind, "primitive");
  assert.equal(winResolved.value, win32.resolve("C:\\a", "b"));
  assert.equal(invokeFiles({ identity: "path.resolve" }, [primitive("/a"), primitive("b")], reject, winAdapter).abstract, true);
  assert.equal(invokeFiles({ identity: "path.relative" }, [primitive("C:\\a"), primitive("D:\\b")], reject, winAdapter).value, win32.relative("C:\\a", "D:\\b"));
  assert.equal(invokeFiles({ identity: "path.relative" }, [primitive("C:a"), primitive("C:\\b")], reject, winAdapter).abstract, true);

  const posixResolved = invokeFiles({ identity: "path.resolve" }, [primitive("/a"), primitive(".."), primitive("b")], reject, posixAdapter);
  assert.equal(posixResolved.kind, "primitive");
  assert.equal(posixResolved.value, posix.resolve("/a", "..", "b"));
  assert.equal(invokeFiles({ identity: "path.resolve" }, [primitive("C:\\a"), primitive("b")], reject, posixAdapter).abstract, true);
});

// verifies: B-f487245e, B-e4318adc, B-09631020, B-f5280d54, B-8c8b7197, B-e66944f0
test("Slice 2 parity: shortcut, run-recovery, certify-permissions, and bug-report obey POSIX and Win32 adapters on any host OS", async () => {
  const posixAdapter = createPlatformAdapter("darwin");
  const freebsdAdapter = createPlatformAdapter("freebsd");
  const winAdapter = createPlatformAdapter("win32");

  // shortcutDrift
  const scRoot = fixtureDir("gdd-adapter-shortcut-");
  writeFileSync(join(scRoot, "gdd"), readFileSync(join(processRoot, SHORTCUTS.gdd.source)));
  writeFileSync(join(scRoot, "gdd.cmd"), readFileSync(join(processRoot, SHORTCUTS["gdd.cmd"].source)));
  chmodSync(join(scRoot, "gdd"), 0o644);
  assert.deepEqual(shortcutDrift(processRoot, scRoot, { adapter: winAdapter }), []);
  assert.deepEqual(shortcutDrift(processRoot, scRoot, { adapter: posixAdapter }), [{ path: "gdd", reason: "not_executable" }]);

  // run-recovery: syncDirectory & renameDirSync
  const recDir = fixtureDir("gdd-adapter-recovery-");
  assert.doesNotThrow(() => syncDirectory(join(recDir, "does-not-exist"), { adapter: winAdapter }));
  assert.throws(() => syncDirectory(join(recDir, "does-not-exist"), { adapter: posixAdapter }));

  let winAttempts = 0;
  renameDirSync(() => {
    winAttempts += 1;
    if (winAttempts < 3) throw Object.assign(new Error("locked"), { code: "EPERM" });
  }, "a", "b", { adapter: winAdapter, retryCustomRename: true });
  assert.equal(winAttempts, 3);

  let posixAttempts = 0;
  assert.throws(
    () => renameDirSync(() => {
      posixAttempts += 1;
      throw Object.assign(new Error("locked"), { code: "EPERM" });
    }, "a", "b", { adapter: posixAdapter, retryCustomRename: true }),
    (err) => err?.code === "EPERM",
  );
  assert.equal(posixAttempts, 1);

  // certify-permissions: darwin/linux supported; win32, freebsd, and unlisted process.platform exit 3
  const permRoot = fixtureDir("gdd-adapter-perm-");
  const reviewed = join(permRoot, "reviewed");
  const scratchBase = join(permRoot, "scratch");
  mkdirSync(reviewed);
  mkdirSync(scratchBase);
  const posixPermOpts = process.platform === "win32"
    ? { adapter: posixAdapter, realpath: (p) => p, mkdtemp: (p) => `${p}test`, rm: () => {} }
    : { adapter: posixAdapter };
  const [permWs, permBase] = process.platform === "win32" ? ["/tmp/gdd-reviewed", "/tmp/gdd-scratch"] : [reviewed, scratchBase];
  const [scratch, toml] = reviewPermissions(permWs, permBase, posixPermOpts).split("\n");
  assert.match(toml, /extends=":read-only"/);
  assert.throws(() => reviewPermissions(reviewed, scratchBase, { adapter: winAdapter }), PlatformUnsupported);
  assert.throws(() => reviewPermissions(reviewed, scratchBase, { adapter: freebsdAdapter }), PlatformUnsupported);

  const helper = fileURLToPath(new URL("../scripts/certify-permissions.mjs", import.meta.url));
  for (const host of ["win32", "freebsd", "android", "cygwin"]) {
    const preload = join(permRoot, `preload-${host}.mjs`);
    writeFileSync(preload, `Object.defineProperty(process, "platform", { value: ${JSON.stringify(host)} });\n`);
    const res = spawnSync(process.execPath, ["--import", pathToFileURL(preload).href, helper, reviewed, scratchBase], { encoding: "utf8" });
    assert.equal(res.status, 3, `${host} should exit 3: ${res.stderr}`);
    assert.match(res.stderr, /certifier_permissions_unsupported/);
  }
  assert.ok(scratch);

  // bug-report os diagnostic
  const ws = fixtureDir("gdd-adapter-bug-");
  const winReport = await runBugReport({
    workspace: ws,
    dryRun: true,
    title: "Adapter bug report test",
    description: "Verify os environment diagnostic uses injected platform adapter.",
    adapter: winAdapter,
    getVersion: () => "1.0.0",
    getStatusSummary: () => "ok",
  });
  assert.equal(winReport.payload.environment.os, `win32-${process.arch}`);
  const freebsdReport = await runBugReport({
    workspace: ws,
    dryRun: true,
    title: "Adapter bug report test",
    description: "Verify os environment diagnostic uses injected platform adapter.",
    adapter: freebsdAdapter,
    getVersion: () => "1.0.0",
    getStatusSummary: () => "ok",
  });
  assert.equal(freebsdReport.payload.environment.os, `freebsd-${process.arch}`);
});

// verifies: B-e66944f0
test("Rule 17: Slice 2 migrated helpers refuse invalid, falsy, or contradictory adapter/platform selectors", async () => {
  const badOpts = [{ adapter: null }, { adapter: "" }, { platform: "android" }, { adapter: "win32", platform: "linux" }];
  for (const opts of badOpts) {
    assert.throws(() => runRungInvocation("/repo/.gdd-controller", opts), (err) => err?.code === "invalid_value");
    assert.throws(() => spawnCertifier("echo", {}, opts), (err) => err?.code === "invalid_value");
    assert.throws(() => testShell("echo", opts), (err) => err?.code === "invalid_value");
    assert.throws(() => walkLadder({ processRoot: "/r", workspace: "/w", rungs: [], sandbox: "read-only", prompt: "p", timeout: null, dir: "/d", ...opts }), (err) => err?.code === "invalid_value");
    assert.throws(() => executableResolution("node", "/repo", { PATH: "/usr/bin" }, opts), (err) => err?.code === "invalid_value");
    assert.throws(() => shortcutDrift(processRoot, processRoot, opts), (err) => err?.code === "invalid_value");
    assert.throws(() => syncDirectory("/tmp", opts), (err) => err?.code === "invalid_value");
    assert.throws(() => renameDirSync(() => {}, "a", "b", opts), (err) => err?.code === "invalid_value");
    await assert.rejects(
      () => runBugReport({ workspace: processRoot, dryRun: true, title: "Bad adapter", description: "Check invalid adapter refusal.", ...opts }),
      (err) => err?.code === "invalid_value",
    );
  }
  for (const badTarget of ["", null, undefined, "android", false]) {
    assert.throws(() => cliCommand("codex", {}, badTarget), (err) => err?.code === "invalid_value");
    assert.throws(() => cliReachable("codex", {}, badTarget), (err) => err?.code === "invalid_value");
    assert.throws(() => invokeFiles({ identity: "path.resolve" }, [primitive("/a")], () => {}, badTarget), (err) => err?.code === "invalid_value");
  }
  assert.throws(() => reviewPermissions(processRoot, processRoot, { adapter: null }), (err) => err?.code === "invalid_value");
  assert.throws(() => reviewPermissions(processRoot, processRoot, { adapter: "win32", platform: "linux" }), (err) => err?.code === "invalid_value");
});

// verifies: B-e66944f0
test("dual-adapter defaultTestConcurrency and subprocessTimeoutMs scale POSIX and Win32 targets and refuse invalid numeric inputs", () => {
  const posixAdapter = createPlatformAdapter("linux");
  const darwinAdapter = createPlatformAdapter("darwin");
  const winAdapter = createPlatformAdapter("win32");

  assert.ok(WIN32_TEST_CONCURRENCY_CAP >= 6 && WIN32_TEST_CONCURRENCY_CAP <= 12);
  assert.equal(WIN32_TEST_CONCURRENCY_CAP, 8);

  const hostCpus = availableParallelism();
  assert.equal(posixAdapter.defaultTestConcurrency(), Math.max(1, hostCpus - 1));
  assert.equal(winAdapter.defaultTestConcurrency(), Math.max(1, Math.min(WIN32_TEST_CONCURRENCY_CAP, hostCpus - 1)));

  for (const [cpus, expectedPosix, expectedWin] of [
    [1, 1, 1],
    [2, 1, 1],
    [4, 3, 3],
    [9, 8, 8],
    [16, 15, 8],
    [64, 63, 8],
  ]) {
    assert.equal(posixAdapter.defaultTestConcurrency(cpus), expectedPosix);
    assert.equal(darwinAdapter.defaultTestConcurrency(cpus), expectedPosix);
    assert.equal(winAdapter.defaultTestConcurrency(cpus), expectedWin);
  }

  for (const [baseMs, expectedPosix, expectedWin] of [
    [1, 1, 2],
    [200, 200, 400],
    [5000, 5000, 10000],
    [30000, 30000, 60000],
  ]) {
    assert.equal(posixAdapter.subprocessTimeoutMs(baseMs), expectedPosix);
    assert.equal(darwinAdapter.subprocessTimeoutMs(baseMs), expectedPosix);
    assert.equal(winAdapter.subprocessTimeoutMs(baseMs), expectedWin);
  }

  for (const adapter of [posixAdapter, winAdapter]) {
    for (const bad of [0, -1, 1.5, NaN, Infinity, -Infinity, "4", "", null, undefined, {}, [], Number.MAX_SAFE_INTEGER + 1]) {
      assert.throws(
        () => adapter.defaultTestConcurrency(bad),
        (err) => err?.code === "invalid_value",
        `${adapter.kind} defaultTestConcurrency(${JSON.stringify(bad)}) must refuse invalid_value`,
      );
      assert.throws(
        () => adapter.subprocessTimeoutMs(bad),
        (err) => err?.code === "invalid_value",
        `${adapter.kind} subprocessTimeoutMs(${JSON.stringify(bad)}) must refuse invalid_value`,
      );
    }
    assert.throws(() => adapter.subprocessTimeoutMs(), (err) => err?.code === "invalid_value");
  }
  assert.throws(
    () => winAdapter.subprocessTimeoutMs(Number.MAX_SAFE_INTEGER),
    (err) => err?.code === "invalid_value",
  );
});
