// Process designer: Rodney Willis
// Native Windows regression coverage for shell launchers, path translation,
// permission fallbacks, session-root matching, and large-brief delivery.
import { fixtureDir } from "./fixture-temp.mjs";
import { populateToolBin, windowsGitBash, withPath } from "./fakegit-fixture.mjs";
import { collect, launch, script, setLadder } from "./certify-script-fixture.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { delimiter, join, relative } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { envAnyCase, resolveWindowsCommand, windowsBash } from "../lib/models.mjs";
import { createPlatformAdapter } from "../lib/platform.mjs";
import { runRungInvocation, rungCommandLine } from "../lib/run.mjs";
import { insideRoots } from "../lib/session-sync.mjs";
import { runShell } from "../lib/testruns.mjs";

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));
const processRoot = fileURLToPath(new URL("../", import.meta.url));
const rungScript = fileURLToPath(new URL("../scripts/rung.sh", import.meta.url));

/** Workspace wired to fake CLIs without helperOnPosix so real win32 behavior runs. */
function nativeCertifyFixture(bodies) {
  const root = fixtureDir("gdd-win-launchers-");
  const home = join(root, "home");
  mkdirSync(home);
  const init = spawnSync(process.execPath, [controller, "--workspace", root, "init"], { encoding: "utf8" });
  assert.equal(JSON.parse(init.stdout).ok, true, init.stdout);
  symlinkSync(processRoot.replace(/[\\/]$/, ""), join(root, ".gdd-controller"), process.platform === "win32" ? "junction" : "dir");
  const bin = join(root, "bin");
  mkdirSync(bin);
  const log = join(fixtureDir("gdd-win-launchers-log-"), "calls.log");
  const logPosix = log.replace(/\\/g, "/");
  for (const [name, body] of Object.entries(bodies)) {
    writeFileSync(join(bin, name), `#!/bin/sh\nprintf '%s\\n' "${name} $*" >> "${logPosix}"\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  }
  const pathEnv = populateToolBin(bin, ["node", "bash", "sh", "sleep", "tee", "rm", "mkdir", "git"].filter((t) => !bodies[t])).join(delimiter);
  const brief = join(root, "brief.md");
  writeFileSync(brief, "Consistency sweep brief: GOAL-2026-11-fixture, batch 1 of 1\n");
  return { root, bin, log, brief, home, pathEnv };
}

// verifies: B-fb64c266, B-5128306f
test("runShell cleans up its temporary .sh runner even when given a relative stdoutPath", () => {
  const ws = fixtureDir("gdd-win-runshell-");
  const relDir = relative(process.cwd(), ws);
  const outPath = join(relDir, "out.txt");
  const errPath = join(relDir, "err.txt");
  const status = runShell(ws, "node -e 'process.stdout.write(\"ok-shell\")'", outPath, errPath);
  assert.deepEqual(status, { exit_code: 0, signal: null });
  assert.equal(readFileSync(join(ws, "out.txt"), "utf8"), "ok-shell");
  assert.equal(existsSync(`${join(ws, "out.txt")}.sh`), false);
});

// verifies: B-c304a7db
test("envAnyCase skips undefined case variants and returns the defined value", () => {
  assert.equal(envAnyCase({ Path: undefined, PATH: "C:\\Tools" }, "PATH"), "C:\\Tools");
  assert.equal(envAnyCase({ PATH: undefined, Path: "D:\\Tools" }, "PATH"), "D:\\Tools");
  assert.equal(envAnyCase({ PATH: undefined, Path: undefined }, "PATH"), undefined);
});

// verifies: B-9eb0f797, B-6f8ed47f, B-09631020
test("windowsBash resolves 3-level Git\\ucrt64\\bin\\git.exe installs and excludes WindowsApps\\bash.exe", () => {
  const root = "C:\\repo\\.gdd-controller";
  const scriptPath = "C:/repo/.gdd-controller/scripts/run-rung.sh";
  const ucrt = runRungInvocation(root, {
    platform: "win32",
    env: { PATH: "D:\\Tools\\Git\\ucrt64\\bin", SystemRoot: "C:\\Windows" },
    isFile: (p) => p === "D:\\Tools\\Git\\ucrt64\\bin\\git.exe" || p === "D:\\Tools\\Git\\bin\\bash.exe",
  });
  assert.deepEqual(ucrt, { bash: "D:\\Tools\\Git\\bin\\bash.exe", script: scriptPath });

  const apps = "C:\\Users\\me\\AppData\\Local\\Microsoft\\WindowsApps";
  assert.throws(
    () => runRungInvocation(root, {
      platform: "win32",
      env: { PATH: `${apps};C:\\Windows\\System32`, SystemRoot: "C:\\Windows" },
      isFile: (p) => p === `${apps}\\bash.exe` || p === "C:\\Windows\\System32\\bash.exe",
    }),
    (err) => err.code === "run_failed" && /Git for Windows bash was not found/.test(err.message),
  );
});

// verifies: B-1567e544, B-e5cfcea3, B-09631020
test("insideRoots matches Windows backslash, mixed-slash, and mixed-case paths accurately", () => {
  const roots = ["C:\\Users\\me\\repo"];
  assert.equal(insideRoots(roots, "C:\\Users\\me\\repo", "win32"), true);
  assert.equal(insideRoots(roots, "C:\\Users\\me\\repo\\nested\\sub", "win32"), true);
  assert.equal(insideRoots(roots, "C:/Users/me/repo/nested", "win32"), true);
  assert.equal(insideRoots(roots, "c:\\Users\\ME\\repo\\Nested", "win32"), true);
  assert.equal(insideRoots(roots, "c:/users/me/repo", "win32"), true);
  assert.equal(insideRoots(roots, "C:\\Users\\me\\repo-other", "win32"), false);
});

// verifies: B-6f8ed47f, B-9f5ce946, B-09631020
test("rung.sh and certify.sh normalize drive-letter SCRATCH, NODE_WS, NODE_SCRATCH, and resolve_here under Git Bash", () => {
  const scratchBase = fixtureDir("gdd-win-scratch-");
  const driveScratch = `${scratchBase.replace(/\\/g, "/")}/`;
  const check = spawnSync(windowsGitBash(), ["-c", [
    'SCRATCH="$1"',
    'case "$SCRATCH" in /*|[A-Za-z]:[\\\\/]*) ;; *) SCRATCH="$PWD/$SCRATCH" ;; esac',
    'SCRATCH="${SCRATCH%/}"',
    'NODE_SCRATCH="$SCRATCH"',
    'case "$SCRATCH" in /*|[A-Za-z]:[\\\\/]*) if CAND="$(cd "$SCRATCH" 2>/dev/null && pwd -W 2>/dev/null)" && [ -n "$CAND" ]; then NODE_SCRATCH="$CAND"; fi ;; esac',
    'source "$2"',
    'resolve_here node',
    'printf "SCRATCH=%s\\nNODE_SCRATCH=%s\\nNODE_BIN=%s\\n" "$SCRATCH" "$NODE_SCRATCH" "$NODE_BIN"',
  ].join("\n"), "probe", driveScratch, rungScript], { encoding: "utf8" });
  assert.equal(check.status, 0, check.stderr);
  assert.match(check.stdout, /^SCRATCH=[^\r\n]+[^/\\]$/m);
  if (process.platform === "win32") assert.match(check.stdout, /^NODE_SCRATCH=[A-Za-z]:\//m);
  assert.match(check.stdout, /^NODE_BIN=\S+/m);
});

// verifies: B-f5280d54
test("native win32 Codex rung skips as certifier_permissions_unsupported and falls through to Claude", { skip: process.platform !== "win32" }, async () => {
  const f = nativeCertifyFixture({ codex: 'echo "VERDICT: PASS"', claude: 'echo "VERDICT: PASS"' });
  setLadder(f, ["codex gpt-6-astra medium", "claude opus high"]);
  const result = await collect(launch(windowsGitBash(), [script, f.brief, f.root], {
    env: withPath({ ...process.env, GDD_CERTIFY_RUNG_TIMEOUT: undefined, HOME: f.home }, f.pathEnv),
  }));
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /certify\.sh: skipping codex gpt-6-astra medium: unreachable \(certifier_permissions_unsupported/);
  assert.match(result.stderr, /certify\.sh: answered by claude opus high/);
  assert.match(result.stdout, /VERDICT: PASS/);
  assert.deepEqual(readFileSync(f.log, "utf8").trim().split(/\r?\n/).map((l) => l.split(" ")[0]), ["claude"]);
});

// verifies: B-6f8ed47f, B-c6d58b95, B-09631020
test("native win32 described certifier allocates private scratch outside WS when permission helper returns exit 3", async () => {
  const f = nativeCertifyFixture({
    acme: 'printf "scratch=%s\\n" "$TMPDIR"; [ -d "$TMPDIR" ] && : > "$TMPDIR/touched" && echo "VERDICT: PASS"',
  });
  const desc = join(f.root, "acme.json");
  writeFileSync(desc, JSON.stringify({
    name: "acme",
    command: "acme",
    launch: ["run", "--model", "{model}", "{reasoning}", "{permissions}", "--cwd", "{workspace}", "{prompt}"],
    permissions: { read_only: ["--mode", "read-only"], workspace_write: ["--mode", "write"] },
    reasoning: { none: [], minimal: [], low: [], medium: [], high: ["--effort", "high"], xhigh: [], max: [] },
    usage: "none",
  }));
  const add = spawnSync(process.execPath, [controller, "--workspace", f.root, "models", "provider", "add", "--file", desc, "--approved-by", "tester"], { encoding: "utf8" });
  assert.equal(JSON.parse(add.stdout).ok, true, add.stdout);
  setLadder(f, ["acme m1 high"]);
  for (const args of [["init", "-q"], ["add", "-A"], ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "commit", "-qm", "init"]]) {
    const g = spawnSync("git", ["-C", f.root, ...args], { encoding: "utf8" });
    assert.equal(g.status, 0, g.stderr);
  }
  const result = await collect(launch(windowsGitBash(), [script, f.brief, f.root], {
    env: withPath({ ...process.env, GDD_CERTIFY_RUNG_TIMEOUT: undefined, HOME: f.home }, f.pathEnv),
  }));
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /certify\.sh: answered by acme m1 high/);
  const scratch = result.stdout.match(/^scratch=(.+)$/m)?.[1]?.trim();
  assert.ok(scratch, result.stdout);
  assert.equal(scratch.replace(/\\/g, "/").startsWith(f.root.replace(/\\/g, "/") + "/"), false);
  assert.equal(existsSync(scratch), false);
});

// verifies: B-26ab1999
test("rungCommandLine compacts >16 KiB prompts to brief-file without overflowing argv", () => {
  const ws = fixtureDir("gdd-win-large-brief-");
  const rung = { provider: "codex", model: "m1", reasoning: "high", command: "codex", reachable: true };
  const hugePrompt = `Run brief: header\n${"Detail ".repeat(3000)}`;
  assert.ok(Buffer.byteLength(hugePrompt, "utf8") > 16384);
  const briefPath = join(ws, ".gdd", "runs", "brief.md");
  const cmd = rungCommandLine({ processRoot, workspace: ws, rung, sandbox: "read-only", prompt: hugePrompt, briefPath });
  assert.ok(Buffer.byteLength(cmd, "utf8") < 4096, `expected compact argv, got ${cmd.length}`);
  assert.match(cmd, /brief\.md/);
});

// verifies: B-6f8ed47f, B-c6d58b95, B-09631020
test("certify.sh and rung.sh translate POSIX script, workspace, and TMPDIR paths under MSYS2_ARG_CONV_EXCL=*", async () => {
  const f = nativeCertifyFixture({
    acme: 'echo "VERDICT: PASS"',
    copilot: 'test -f "$COPILOT_PROVIDERS_CONFIG" && echo "VERDICT: PASS"',
  });
  const desc = join(f.root, "acme.json");
  writeFileSync(desc, JSON.stringify({
    name: "acme",
    command: "acme",
    launch: ["run", "--model", "{model}", "{reasoning}", "{permissions}", "--cwd", "{workspace}", "{prompt}"],
    permissions: { read_only: ["--mode", "read-only"], workspace_write: ["--mode", "write"] },
    reasoning: { none: [], minimal: [], low: [], medium: [], high: ["--effort", "high"], xhigh: [], max: [] },
    usage: "none",
  }));
  const add = spawnSync(process.execPath, [controller, "--workspace", f.root, "models", "provider", "add", "--file", desc, "--approved-by", "tester"], { encoding: "utf8" });
  assert.equal(JSON.parse(add.stdout).ok, true, add.stdout);
  for (const args of [["init", "-q"], ["add", "-A"], ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "commit", "-qm", "init"]]) {
    const g = spawnSync("git", ["-C", f.root, ...args], { encoding: "utf8" });
    assert.equal(g.status, 0, g.stderr);
  }
  const toPosix = (p) => {
    const s = p.replace(/\\/g, "/");
    return process.platform === "win32" && /^[A-Za-z]:\//.test(s) ? `/${s[0].toLowerCase()}${s.slice(2)}` : s;
  };
  const posixScript = toPosix(script);
  const posixBrief = toPosix(f.brief);
  const posixRoot = toPosix(f.root);
  const baseEnv = { ...process.env, GDD_CERTIFY_RUNG_TIMEOUT: undefined, HOME: f.home, MSYS2_ARG_CONV_EXCL: "*" };

  // (a, b) Described certifier invoked via POSIX /c/... script, brief, and ws paths.
  setLadder(f, ["acme m1 high"]);
  const descRes = await collect(launch(windowsGitBash(), [posixScript, posixBrief, posixRoot], { env: withPath(baseEnv, f.pathEnv) }));
  assert.equal(descRes.status, 0, descRes.stderr);
  assert.match(descRes.stdout, /VERDICT: PASS/);

  // (c) Served copilot rung with TMPDIR=/tmp under MSYS2_ARG_CONV_EXCL=*.
  const copilotLadder = spawnSync(process.execPath, [controller, "--workspace", f.root, "models", "set", "--role", "certifier", "--rung", "served harness=copilot model=m1 format=openai endpoint=http://127.0.0.1:9/v1 reasoning=low probe=none", "--approved-by", "tester"], { encoding: "utf8" });
  assert.equal(JSON.parse(copilotLadder.stdout).ok, true, copilotLadder.stdout);
  const servedRes = await collect(launch(windowsGitBash(), [posixScript, posixBrief, posixRoot], { env: withPath({ ...baseEnv, TMPDIR: "/tmp" }, f.pathEnv) }));
  assert.equal(servedRes.status, 0, servedRes.stderr);
  assert.match(servedRes.stdout, /VERDICT: PASS/);
});

// verifies: B-09631020, B-e66944f0
test("windowsBash(env) uses default regularFile against real temp files and refuses run_failed when missing", () => {
  const root = fixtureDir("gdd-win-bash-real-");
  const gitCmd = join(root, "Git", "cmd");
  const gitBin = join(root, "Git", "bin");
  mkdirSync(gitCmd, { recursive: true });
  mkdirSync(gitBin, { recursive: true });
  writeFileSync(join(gitCmd, "git.exe"), "");
  writeFileSync(join(gitBin, "bash.exe"), "");

  assert.equal(windowsBash({ PATH: gitCmd }), join(gitBin, "bash.exe"));

  const pf = join(root, "ProgramFiles");
  const pfBin = join(pf, "Git", "bin");
  const emptyDir = join(root, "empty");
  mkdirSync(pfBin, { recursive: true });
  mkdirSync(emptyDir, { recursive: true });
  writeFileSync(join(pfBin, "bash.exe"), "");
  assert.equal(windowsBash({ PATH: emptyDir, ProgramFiles: pf }), join(pfBin, "bash.exe"));

  // A directory named bash.exe is not a regular file.
  const dirOnly = join(root, "dir-only");
  mkdirSync(join(dirOnly, "bash.exe"), { recursive: true });
  assert.throws(
    () => windowsBash({ PATH: dirOnly }),
    (err) => err.code === "run_failed" && /Git for Windows bash was not found/.test(err.message),
  );
});

// verifies: B-09631020, B-e66944f0
test("resolveWindowsCommand uses default regularFile against real temp files for .exe/.com, node, and sh/bash shebangs on win32", () => {
  const root = fixtureDir("gdd-win-cmd-real-");
  const bin = join(root, "bin");
  const gitCmd = join(root, "Git", "cmd");
  const gitBin = join(root, "Git", "bin");
  mkdirSync(bin, { recursive: true });
  mkdirSync(gitCmd, { recursive: true });
  mkdirSync(gitBin, { recursive: true });
  writeFileSync(join(gitCmd, "git.exe"), "");
  writeFileSync(join(gitBin, "bash.exe"), "");

  writeFileSync(join(bin, "git.exe"), "");
  writeFileSync(join(bin, "tool.com"), "");
  writeFileSync(join(bin, "nodecli"), "#!/usr/bin/env node\nconsole.log('ok');\n");
  writeFileSync(join(bin, "shcli"), "#!/bin/sh\necho ok\n");
  writeFileSync(join(bin, "bashcli"), "#!/usr/bin/env bash\necho ok\n");
  writeFileSync(join(bin, "fakeinterp"), "#!/bin/sh\necho interp\n");
  writeFileSync(join(bin, "envcli"), "#!/usr/bin/env fakeinterp\n");
  writeFileSync(join(bin, "loopcli"), "#!/usr/bin/env loopcli\n");
  writeFileSync(join(bin, "pycli"), "#!/usr/bin/env python3\nprint('ok')\n");
  writeFileSync(join(bin, "noshebang"), "plain text\n");
  mkdirSync(join(bin, "dirtool.exe"), { recursive: true });
  mkdirSync(join(bin, "dirtool"), { recursive: true });

  const env = { PATH: `${bin};${gitCmd}` };
  assert.deepEqual(resolveWindowsCommand("git", env, { platform: "win32" }), { file: join(bin, "git.exe"), prefix: [] });
  assert.deepEqual(resolveWindowsCommand("tool", env, { platform: "win32" }), { file: join(bin, "tool.com"), prefix: [] });
  assert.deepEqual(resolveWindowsCommand("nodecli", env, { platform: "win32" }), { file: process.execPath, prefix: [join(bin, "nodecli")] });
  assert.deepEqual(resolveWindowsCommand("shcli", env, { platform: "win32" }), { file: join(gitBin, "bash.exe"), prefix: [join(bin, "shcli")] });
  assert.deepEqual(resolveWindowsCommand("bashcli", env, { platform: "win32" }), { file: join(gitBin, "bash.exe"), prefix: [join(bin, "bashcli")] });
  assert.deepEqual(resolveWindowsCommand("envcli", env, { platform: "win32" }), { file: join(gitBin, "bash.exe"), prefix: [join(bin, "fakeinterp"), join(bin, "envcli")] });
  assert.deepEqual(resolveWindowsCommand("loopcli", env, { platform: "win32" }), { file: "loopcli", prefix: [] });
  assert.deepEqual(resolveWindowsCommand("pycli", env, { platform: "win32" }), { file: "pycli", prefix: [] });
  assert.deepEqual(resolveWindowsCommand("noshebang", env, { platform: "win32" }), { file: "noshebang", prefix: [] });
  assert.deepEqual(resolveWindowsCommand("missing", env, { platform: "win32" }), { file: "missing", prefix: [] });
  assert.deepEqual(resolveWindowsCommand("dirtool", env, { platform: "win32" }), { file: "dirtool", prefix: [] });
});

// verifies: B-09631020, B-e66944f0
test("resolveWindowsCommand supports dual-target adapter/platform injection, passthroughs, and invalid_value refusals", () => {
  const files = new Set([
    "D:\\Tools\\git.exe",
    "D:\\Tools\\legacy.com",
    "D:\\Tools\\nodewrap",
    "D:\\Tools\\shwrap",
    "D:\\Tools\\bashwrap",
    "D:\\Tools\\helperwrap",
    "D:\\Tools\\fakehelper",
    "D:\\Tools\\selfwrap",
    "D:\\Tools\\badwrap",
    "D:\\Tools\\Git\\cmd\\git.exe",
    "D:\\Tools\\Git\\bin\\bash.exe",
  ]);
  const heads = {
    "D:\\Tools\\nodewrap": "#!/usr/bin/env node\n",
    "D:\\Tools\\shwrap": "#!/usr/bin/env sh\n",
    "D:\\Tools\\bashwrap": "#!/bin/bash\n",
    "D:\\Tools\\helperwrap": "#!/usr/bin/env fakehelper\n",
    "D:\\Tools\\fakehelper": "#!/bin/sh\n",
    "D:\\Tools\\selfwrap": "#!/usr/bin/env selfwrap\n",
  };
  const isFile = (p) => files.has(p);
  const readHead = (p) => {
    if (p === "D:\\Tools\\badwrap") throw new Error("unreadable");
    return heads[p] ?? "";
  };
  const env = { PATH: "D:\\Tools;D:\\Tools\\Git\\cmd" };
  const winAdapter = createPlatformAdapter("win32");
  const posixAdapter = createPlatformAdapter("posix");

  assert.deepEqual(resolveWindowsCommand("git", env, { adapter: winAdapter, isFile, readHead }), { file: "D:\\Tools\\git.exe", prefix: [] });
  assert.deepEqual(resolveWindowsCommand("legacy", env, { adapter: winAdapter, isFile, readHead }), { file: "D:\\Tools\\legacy.com", prefix: [] });
  assert.deepEqual(resolveWindowsCommand("nodewrap", env, { adapter: winAdapter, isFile, readHead }), { file: process.execPath, prefix: ["D:\\Tools\\nodewrap"] });
  assert.deepEqual(resolveWindowsCommand("shwrap", env, { adapter: winAdapter, isFile, readHead }), { file: "D:\\Tools\\Git\\bin\\bash.exe", prefix: ["D:\\Tools\\shwrap"] });
  assert.deepEqual(resolveWindowsCommand("bashwrap", env, { adapter: winAdapter, isFile, readHead }), { file: "D:\\Tools\\Git\\bin\\bash.exe", prefix: ["D:\\Tools\\bashwrap"] });
  assert.deepEqual(resolveWindowsCommand("helperwrap", env, { adapter: winAdapter, isFile, readHead }), { file: "D:\\Tools\\Git\\bin\\bash.exe", prefix: ["D:\\Tools\\fakehelper", "D:\\Tools\\helperwrap"] });
  assert.deepEqual(resolveWindowsCommand("selfwrap", env, { adapter: winAdapter, isFile, readHead }), { file: "selfwrap", prefix: [] });
  assert.deepEqual(resolveWindowsCommand("badwrap", env, { adapter: winAdapter, isFile, readHead }), { file: "badwrap", prefix: [] });
  assert.deepEqual(resolveWindowsCommand("bad", { Path: "D:\\Tools" }, { platform: "win32", isFile: (p) => ["D:\\Tools\\bad", "D:\\Tools\\foo.exe"].includes(p), readHead: () => "#!/usr/bin/env foo/bar\n" }), { file: "bad", prefix: [] });

  // POSIX passthrough ignores Windows lookup even when matching files exist.
  assert.deepEqual(resolveWindowsCommand("git", env, { platform: "posix", isFile, readHead }), { file: "git", prefix: [] });
  assert.deepEqual(resolveWindowsCommand("git", env, { adapter: posixAdapter, isFile, readHead }), { file: "git", prefix: [] });

  // Direct paths and invalid/control-character command names fall back cleanly without lookup.
  for (const passthrough of ["C:\\Tools\\git.exe", "./bin/tool", "dir/tool", "", "bad\0cmd", "bad\ncmd", "bad\rcmd", null, 123]) {
    assert.deepEqual(resolveWindowsCommand(passthrough, env, { adapter: winAdapter, isFile, readHead }), { file: passthrough, prefix: [] });
  }

  // Closed-set platform/adapter refusal (Rule 17).
  for (const badOptions of [
    { platform: "bogus" },
    { adapter: null },
    { platform: "win32", adapter: posixAdapter },
    null,
    [],
  ]) {
    assert.throws(
      () => resolveWindowsCommand("git", env, badOptions),
      (err) => err?.code === "invalid_value",
    );
  }
});
