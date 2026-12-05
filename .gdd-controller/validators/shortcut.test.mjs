// Process designer: Rodney Willis
// The root shortcut: ./gdd passes through to the controller, checks Node,
// refuses --workspace, opens the app; install, init and package carry it
// under the marker-line clash rule; surfaces check holds the root copies to
// their source. Every fixture lives in a directory removed in t.after().
import { fixtureDir } from "./fixture-temp.mjs";
import { windowsGitInstall, windowsPosixSh } from "./fakegit-fixture.mjs";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync,
  realpathSync, rmSync, statSync, symlinkSync, writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { createServer as createNetServer } from "node:net";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { distributionPathPrefixes, repoKind } from "../lib/bundle.mjs";
import { SHORTCUTS, readShortcuts, shortcutDrift, shortcutOwnership } from "../lib/shortcut.mjs";
import { renderSurfaces } from "../lib/surfaces.mjs";

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));
const processRoot = fileURLToPath(new URL("../", import.meta.url)).replace(/[/\\]$/, "");
const repoRoot = dirname(processRoot);
const shSource = join(processRoot, "shortcut/gdd.sh");
const cmdSource = join(processRoot, "shortcut/gdd.cmd");
const NODE = process.execPath;
const IS_WIN = process.platform === "win32";
const GIT_ROOT = windowsGitInstall();
const POSIX_SH = windowsPosixSh();
const DIRNAME_BIN = IS_WIN ? join(GIT_ROOT, "usr", "bin", "dirname.exe") : null;

function normWinPath(value) {
  return IS_WIN ? String(value).replace(/\\/g, "/") : String(value);
}

function msysPath(value) {
  if (!IS_WIN) return value;
  return String(value).replace(/\\/g, "/").replace(/^([A-Za-z]):/, (_, drive) => `/${drive.toLowerCase()}`);
}

function tempDir(t, prefix) {
  const dir = IS_WIN ? realpathSync.native(fixtureDir(prefix)) : realpathSync(fixtureDir(prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  return dir;
}

function run(file, args, options = {}) {
  return spawnSync(file, args, { encoding: "utf8", timeout: 60_000, ...options });
}

function gddJson(workspace, args, options = {}) {
  const result = run(NODE, [controller, "--workspace", workspace, "--actor", "tester", ...args], options);
  assert.ok(result.stdout, `no output from ${args.join(" ")}: ${result.stderr}`);
  return { ...JSON.parse(result.stdout), status: result.status, stderr: result.stderr };
}

/** A process-source workspace packaged into a zip, the way an adopter receives GDD. */
function packagedZip(t) {
  const source = tempDir(t, "gdd-shortcut-src-");
  gddJson(source, ["init"]);
  writeFileSync(join(source, ".gdd-source.json"), JSON.stringify({ process_source: ".gdd-controller" }));
  const zipPath = join(source, "GDD.zip");
  const packed = gddJson(source, ["package", "--output", zipPath, "--version", "1.0.0"]);
  assert.equal(packed.ok, true, packed.message);
  return { zipPath, files: packed.files };
}

function install(target, zipPath, { umask = null } = {}) {
  const argv = [controller, "--workspace", target, "install", "--target", target, "--from", zipPath];
  const result = umask === null || IS_WIN
    ? run(NODE, argv)
    : run(POSIX_SH, ["-c", `umask ${umask}; exec "$0" "$@"`, NODE, ...argv]);
  return { ...JSON.parse(result.stdout), status: result.status, stderr: result.stderr };
}

function copyLfSh(from, to) {
  writeFileSync(to, readFileSync(from, "utf8").replace(/\r\n/g, "\n"), "utf8");
}

/** A directory holding only a copy of the shortcut and a fake controller that echoes what it got. */
function echoRepo(t) {
  const root = tempDir(t, "gdd-shortcut-echo-");
  copyLfSh(shSource, join(root, "gdd"));
  chmodSync(join(root, "gdd"), 0o755);
  mkdirSync(join(root, ".gdd-controller"));
  writeFileSync(join(root, ".gdd-controller/gdd.mjs"), [
    "let input = '';",
    "process.stdin.setEncoding('utf8');",
    "process.stdin.on('data', (c) => { input += c; });",
    "process.stdin.on('end', () => {",
    "  process.stdout.write(JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd(), input }));",
    "  process.stderr.write('echo-stderr');",
    "  process.exitCode = Number(process.env.ECHO_EXIT || 0);",
    "});",
  ].join("\n"));
  return root;
}

/** A PATH directory holding `dirname` and, optionally, a fake `node`. */
function fakePath(t, nodeScript) {
  const bin = tempDir(t, "gdd-shortcut-bin-");
  if (IS_WIN) {
    const dirnameTarget = normWinPath(existsSync(DIRNAME_BIN) ? DIRNAME_BIN : join(dirname(dirname(POSIX_SH)), "usr", "bin", "dirname.exe"));
    writeFileSync(join(bin, "dirname"), `#!/bin/sh\nexec '${dirnameTarget}' "$@"\n`);
    chmodSync(join(bin, "dirname"), 0o755);
  } else {
    symlinkSync(run("/bin/sh", ["-c", "command -v dirname"]).stdout.trim(), join(bin, "dirname"));
  }
  if (nodeScript !== null) {
    writeFileSync(join(bin, "node"), nodeScript);
    chmodSync(join(bin, "node"), 0o755);
  }
  return bin;
}

/** A fake node that reports `version` for the version probe and runs the real node otherwise. */
function nodeReporting(version) {
  return `#!/bin/sh\nif [ "$1" = "-p" ]; then echo '${version}'; exit 0; fi\nexec '${normWinPath(NODE)}' "$@"\n`;
}

function freePort() {
  return new Promise((resolvePort, reject) => {
    const server = createNetServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolvePort(port));
    });
  });
}

function waitForReady(child, label) {
  let stdout = "";
  child.stdout.on("data", (chunk) => { stdout += chunk; });
  return new Promise((resolveReady, reject) => {
    const timer = setTimeout(() => {
      clearInterval(check);
      reject(new Error(`${label}: no ready line within 10s; stdout: ${stdout}`));
    }, 10_000);
    const check = setInterval(() => {
      const line = stdout.split("\n").find((l) => l.trim().startsWith("{"));
      if (line) {
        clearInterval(check);
        clearTimeout(timer);
        resolveReady(JSON.parse(line));
      }
    }, 25);
  });
}

function stopChild(child) {
  return new Promise((done) => {
    if (child.exitCode !== null || child.signalCode !== null) return done();
    child.once("exit", () => done());
    if (IS_WIN && child.pid) {
      spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    } else {
      child.kill();
    }
  });
}

function runAsync(file, args, options = {}) {
  return new Promise((resolveRun) => {
    const child = spawn(file, args, options);
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (c) => { stdout += c; });
    child.stderr.on("data", (c) => { stderr += c; });
    const timer = setTimeout(() => {
      if (IS_WIN && child.pid) spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
      else child.kill();
    }, 30_000);
    child.on("exit", (status) => {
      clearTimeout(timer);
      resolveRun({ status, stdout, stderr });
    });
  });
}

function withWinShEnv(options) {
  const base = options.env ?? process.env;
  const curPath = base.PATH ?? base.Path ?? "";
  const usrBin = join(GIT_ROOT, "usr", "bin");
  const env = { ...base, MSYS: "noglob", PATH: curPath ? `${usrBin};${curPath}` : usrBin };
  delete env.Path;
  delete env.MSYS2_ARG_CONV_EXCL;
  return { ...options, env };
}

function runShortcut(script, args, options = {}) {
  return IS_WIN ? run(POSIX_SH, [script, ...args], withWinShEnv(options)) : run(script, args, options);
}

function spawnShortcut(script, args, options = {}) {
  return IS_WIN ? spawn(POSIX_SH, [script, ...args], withWinShEnv(options)) : spawn(script, args, options);
}

function runShortcutAsync(script, args, options = {}) {
  return IS_WIN ? runAsync(POSIX_SH, [script, ...args], withWinShEnv(options)) : runAsync(script, args, options);
}

/* ------------------------------------------------------------ the files */

// verifies: B-dfd51a24
test("the shortcut source carries the marker on line 2 and the designer credit on line 3, in both shells", () => {
  const sh = readFileSync(shSource, "utf8").replace(/\r\n/g, "\n").split("\n");
  assert.equal(sh[0], "#!/bin/sh");
  assert.equal(sh[1], SHORTCUTS.gdd.marker);
  assert.equal(sh[2], "# Process designer: Rodney Willis");
  const cmd = readFileSync(cmdSource, "utf8").split("\r\n");
  assert.equal(cmd[1], SHORTCUTS["gdd.cmd"].marker);
  assert.equal(cmd[2], "REM Process designer: Rodney Willis");
  assert.ok(!/(^|[^\r])\n/.test(readFileSync(cmdSource, "utf8")), "gdd.cmd uses CRLF line endings throughout");
});

// verifies: B-dfd51a24
test("gdd.sh parses under a strict POSIX shell when one is present", (t) => {
  for (const shell of (IS_WIN ? [POSIX_SH] : ["/bin/sh", "/bin/dash", "/usr/bin/dash"])) {
    try {
      statSync(shell);
    } catch {
      continue;
    }
    const result = run(shell, ["-n", shSource]);
    assert.equal(result.status, 0, `${shell} -n: ${result.stderr}`);
  }
  t.diagnostic("checked every available sh");
});

/* ----------------------------------------------------- pass-through (SC-0001) */

// verifies: B-dfd51a24
test("./gdd passes arguments verbatim, appends only its own root as --workspace, and returns the controller's exit code", (t) => {
  const root = echoRepo(t);
  const args = ["goal", "start", "", "two words", "$HOME", "*", "--title=x y", "--note", "--looks-like-a-flag value"];
  const result = runShortcut(join(root, "gdd"), args, { input: "piped stdin", env: { ...process.env, ECHO_EXIT: "7" } });
  assert.equal(result.status, 7);
  assert.equal(result.stderr, "echo-stderr");
  const echoed = JSON.parse(result.stdout);
  assert.deepEqual(echoed.argv.slice(0, -1).concat(normWinPath(echoed.argv.at(-1))), [...args, "--workspace", normWinPath(root)]);
  assert.equal(echoed.input, "piped stdin");
});

/** A PATH directory with a fake `uname -s`, a fake `cygpath -m`, and a node that prints its own argv. */
function windowsShellPath(t, unameS) {
  const bin = fakePath(t, `#!/bin/sh\nif [ "$1" = "-p" ]; then echo '22.13.0'; exit 0; fi\nfor a in "$@"; do printf '%s\\n' "$a"; done\n`);
  writeFileSync(join(bin, "uname"), `#!/bin/sh\n[ "$1" = "-s" ] && echo '${unameS}'\n`);
  writeFileSync(join(bin, "cygpath"), `#!/bin/sh\n[ "$1" = "-m" ] || exit 9\nprintf 'C:/msys64%s\\n' "$2"\n`);
  chmodSync(join(bin, "uname"), 0o755);
  chmodSync(join(bin, "cygpath"), 0o755);
  return bin;
}

// verifies: B-dfd51a24
test("under MSYS, MinGW and Cygwin ./gdd passes the guard to node --import as a file URL; elsewhere as the plain path", (t) => {
  const root = echoRepo(t);
  mkdirSync(join(root, ".gdd-controller/lib"));
  const guard = join(root, ".gdd-controller/lib/load-guard.mjs");
  writeFileSync(guard, "");
  const expectedRoot = msysPath(root);
  const expectedGuard = msysPath(guard);
  const rest = [`${expectedRoot}/.gdd-controller/gdd.mjs`, "version", "--workspace", expectedRoot];
  for (const unameS of ["MSYS_NT-10.0-26100", "MINGW64_NT-10.0-26100", "CYGWIN_NT-10.0"]) {
    const result = run(POSIX_SH, [join(root, "gdd"), "version"], { env: { PATH: windowsShellPath(t, unameS) } });
    assert.equal(result.status, 0, `${unameS}: ${result.stderr}`);
    assert.deepEqual(result.stdout.trimEnd().split(/\r?\n/), ["--import", `file:///C:/msys64${expectedGuard}`, ...rest], unameS);
  }
  for (const unameS of ["Linux", "Darwin"]) {
    const result = run(POSIX_SH, [join(root, "gdd"), "version"], { env: { PATH: windowsShellPath(t, unameS) } });
    assert.equal(result.status, 0, `${unameS}: ${result.stderr}`);
    assert.deepEqual(result.stdout.trimEnd().split(/\r?\n/), ["--import", expectedGuard, ...rest], unameS);
  }
});

// verifies: B-dfd51a24
test("../gdd from a subdirectory, and a symlinked cwd, still act on the script's own root", (t) => {
  const root = echoRepo(t);
  mkdirSync(join(root, "src/deep"), { recursive: true });
  const fromSub = runShortcut("../../gdd", ["status"], { cwd: join(root, "src/deep") });
  assert.equal(fromSub.status, 0, fromSub.stderr);
  const echoed = JSON.parse(fromSub.stdout);
  assert.deepEqual(echoed.argv.slice(0, -1).concat(normWinPath(echoed.argv.at(-1))), ["status", "--workspace", normWinPath(root)]);
  assert.equal(echoed.cwd, join(root, "src/deep"), "the controller runs in the caller's cwd");

  const elsewhere = tempDir(t, "gdd-shortcut-link-");
  symlinkSync(root, join(elsewhere, "repo"), IS_WIN ? "junction" : "dir");
  const viaLink = runShortcut(join(elsewhere, "repo/gdd"), ["status"], { cwd: elsewhere });
  const viaEchoed = JSON.parse(viaLink.stdout);
  assert.deepEqual(viaEchoed.argv.slice(0, -1).concat(normWinPath(viaEchoed.argv.at(-1))), ["status", "--workspace", normWinPath(root)]);
});

// verifies: B-dfd51a24, B-c824e9b4
test("in an adopter installed from the package, ./gdd and ../gdd match node .gdd-controller/gdd.mjs byte for byte", (t) => {
  const { zipPath } = packagedZip(t);
  const adopter = tempDir(t, "gdd-shortcut-adopter-");
  const installed = install(adopter, zipPath);
  assert.equal(installed.ok, true, installed.message);
  mkdirSync(join(adopter, "src"));
  for (const args of [[], ["status"], ["goals"], ["ideas"], ["help"], ["help", "--json"], ["--help"], ["goal", "start"], ["nosuch"]]) {
    const direct = run(NODE, [".gdd-controller/gdd.mjs", ...args], { cwd: adopter });
    const shortcut = runShortcut("./gdd", args, { cwd: adopter });
    const fromSub = runShortcut("../gdd", args, { cwd: join(adopter, "src") });
    for (const [label, other] of [["./gdd", shortcut], ["../gdd", fromSub]]) {
      assert.equal(other.stdout, direct.stdout, `${label} ${args.join(" ")} stdout`);
      assert.equal(other.stderr, direct.stderr, `${label} ${args.join(" ")} stderr`);
      assert.equal(other.status, direct.status, `${label} ${args.join(" ")} exit code`);
    }
    if (args[0] === "goal") assert.equal(direct.status, 1, "a refused command keeps the controller's exit code");
  }
});

/* ---------------------------------------------- Node check and refusals (SC-0002) */

// verifies: B-dfd51a24, B-624a8959
test("the Bash shortcut parses Node without temporary file writes and preserves arguments and stdin", { skip: process.platform !== "darwin" }, (t) => {
  const root = echoRepo(t);
  const args = ["goals", "", "two words", "*"];
  // macOS Bash 3.2 writes here-documents to files even with a private TMPDIR.
  const result = run("/bin/bash", ["-c", 'ulimit -f 0; exec /bin/bash "$@"', "probe", join(root, "gdd"), ...args], {
    input: "preserved stdin",
    env: { ...process.env, ECHO_EXIT: "7" },
  });
  assert.equal(result.status, 7, result.stderr);
  assert.equal(result.stderr, "echo-stderr");
  const echoed = JSON.parse(result.stdout);
  assert.deepEqual(echoed.argv, [...args, "--workspace", root]);
  assert.equal(echoed.input, "preserved stdin");
});

// verifies: B-624a8959
test("with no node on PATH, ./gdd prints the Node-required line and exits 3", (t) => {
  const root = echoRepo(t);
  const result = run(POSIX_SH, [join(root, "gdd"), "goals"], { env: { PATH: fakePath(t, null) } });
  assert.equal(result.status, 3);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "gdd: Node.js 22.13 or newer is required and was not found on PATH. Install it from https://nodejs.org/ and retry.\n");
});

// verifies: B-624a8959
test("./gdd compares the Node version as integers and ignores a pre-release suffix", (t) => {
  const root = echoRepo(t);
  const cases = [
    ["22.12.9", "old"], ["22.9.0", "old"], ["21.99.99", "old"], ["8.0.0", "old"],
    ["22.13.0", "ok"], ["22.13.1", "ok"], ["23.0.0-nightly20260101", "ok"], ["100.0.0", "ok"], ["22.100.0", "ok"],
    ["", "missing"], ["abc", "missing"], ["22.13", "missing"], ["22.13.0.1", "missing"], ["v22.13.0", "missing"], ["22..13", "missing"],
  ];
  for (const [version, expected] of cases) {
    const result = run(POSIX_SH, [join(root, "gdd"), "goals"], { env: { PATH: fakePath(t, nodeReporting(version)) } });
    if (expected === "ok") {
      assert.equal(result.status, 0, `${version}: ${result.stderr}`);
      const echoed = JSON.parse(result.stdout);
      assert.deepEqual(echoed.argv.slice(0, -1).concat(normWinPath(echoed.argv.at(-1))), ["goals", "--workspace", normWinPath(root)], version);
    } else if (expected === "old") {
      assert.equal(result.status, 3, version);
      assert.equal(result.stderr, `gdd: Node.js 22.13 or newer is required; found ${version}. Install a newer one from https://nodejs.org/.\n`);
      assert.equal(result.stdout, "", `${version} ran nothing`);
    } else {
      assert.equal(result.status, 3, version);
      assert.match(result.stderr, /was not found on PATH/, version);
      assert.equal(result.stdout, "", `${version} ran nothing`);
    }
  }
});

// verifies: B-624a8959
test("./gdd refuses --workspace anywhere in the arguments with exit 3 and runs nothing", (t) => {
  const root = echoRepo(t);
  for (const args of [["--workspace", "/elsewhere", "goals"], ["goals", "--workspace=/elsewhere"], ["app", "--workspace", "/x"]]) {
    const result = runShortcut(join(root, "gdd"), args);
    assert.equal(result.status, 3, args.join(" "));
    assert.equal(result.stdout, "", `${args.join(" ")} ran nothing`);
    assert.equal(result.stderr, `gdd: ./gdd always acts on its own repository (${msysPath(root)}); run that repository's own ./gdd instead of passing --workspace.\n`);
  }
});

// verifies: B-624a8959
test("./gdd outside a GDD repository exits 3 naming its root", (t) => {
  const root = tempDir(t, "gdd-shortcut-bare-");
  copyLfSh(shSource, join(root, "gdd"));
  chmodSync(join(root, "gdd"), 0o755);
  const result = runShortcut(join(root, "gdd"), ["goals"]);
  assert.equal(result.status, 3);
  assert.equal(result.stderr, `gdd: no .gdd-controller in ${msysPath(root)}; this is not a GDD repository.\n`);
  const app = runShortcut(join(root, "gdd"), ["app"]);
  assert.equal(app.status, 3, "app needs the controller check too");
});

/* ------------------------------------------------------ install and init (SC-0003) */

// verifies: B-c824e9b4, B-38dc0d7d, B-6f8ed47f
test("package ships root gdd and gdd.cmd; install writes gdd 0755 under any umask and refreshes both on re-install", (t) => {
  const { zipPath, files } = packagedZip(t);
  assert.ok(files.includes("gdd") && files.includes("gdd.cmd"), "the zip carries both root files");
  const target = tempDir(t, "gdd-shortcut-install-");
  const first = install(target, zipPath, { umask: "077" });
  assert.equal(first.ok, true, first.message);
  assert.equal(first.status, 0);
  assert.ok(first.written.includes("gdd") && first.written.includes("gdd.cmd"));
  if (!IS_WIN) assert.equal(statSync(join(target, "gdd")).mode & 0o777, 0o755);
  assert.deepEqual(readFileSync(join(target, "gdd")), readFileSync(shSource));
  assert.deepEqual(readFileSync(join(target, "gdd.cmd")), readFileSync(cmdSource));

  // A previous install's copy, edited but still carrying the marker, is GDD's and is refreshed.
  writeFileSync(join(target, "gdd"), `${readFileSync(shSource, "utf8")}\n# local edit\n`, { mode: 0o600 });
  chmodSync(join(target, "gdd"), 0o600);
  writeFileSync(join(target, "gdd.cmd"), readFileSync(cmdSource, "utf8").replace("exit /b 3", "exit /b 9"));
  const again = install(target, zipPath, { umask: "077" });
  assert.equal(again.ok, true);
  assert.equal(again.warnings, undefined);
  assert.deepEqual(readFileSync(join(target, "gdd")), readFileSync(shSource));
  assert.deepEqual(readFileSync(join(target, "gdd.cmd")), readFileSync(cmdSource));
  if (!IS_WIN) assert.equal(statSync(join(target, "gdd")).mode & 0o777, 0o755);
});

// verifies: B-28cc5a0d
test("init in an empty repository writes both shortcut files under the clash rule", (t) => {
  const repo = tempDir(t, "gdd-shortcut-init-");
  const result = IS_WIN
    ? run(NODE, [controller, "--workspace", repo, "init"])
    : run(POSIX_SH, ["-c", `umask 077; exec "$0" "$@"`, NODE, controller, "--workspace", repo, "init"]);
  const init = JSON.parse(result.stdout);
  assert.equal(init.ok, true);
  assert.ok(init.changes.includes("+gdd") && init.changes.includes("+gdd.cmd"), JSON.stringify(init.changes));
  if (!IS_WIN) assert.equal(statSync(join(repo, "gdd")).mode & 0o777, 0o755);
  assert.deepEqual(readFileSync(join(repo, "gdd.cmd")), readFileSync(cmdSource));

  const clashed = tempDir(t, "gdd-shortcut-init-clash-");
  writeFileSync(join(clashed, "gdd"), "#!/bin/sh\necho mine\n");
  const second = gddJson(clashed, ["init"]);
  assert.equal(second.ok, true);
  assert.equal(second.status, 0);
  assert.equal(readFileSync(join(clashed, "gdd"), "utf8"), "#!/bin/sh\necho mine\n");
  assert.deepEqual(second.skipped, [{ path: "gdd", reason: "shortcut_clash" }]);
  assert.equal(second.warnings[0].code, "shortcut_clash");
  assert.match(second.stderr, /^warning: gdd exists and is not GDD's shortcut; \.\/gdd was not installed\. Move it and re-run gdd install\.$/m);
  assert.ok(second.changes.includes("+gdd.cmd"), "the other shortcut file is still written");

  const dry = tempDir(t, "gdd-shortcut-init-dry-");
  const preview = gddJson(dry, ["init", "--dry-run"]);
  assert.ok(preview.changes.includes("+gdd"));
  assert.throws(() => lstatSync(join(dry, "gdd")), { code: "ENOENT" }, "--dry-run writes no shortcut");
});

/* ---------------------------------------------------------- clash (SC-0004) */

// verifies: B-c824e9b4, B-ca9c9884
test("install leaves a root gdd that is not GDD's -- file, directory, symlink -- untouched, warns, and installs everything else", (t) => {
  const { zipPath, files } = packagedZip(t);
  const elsewhere = tempDir(t, "gdd-shortcut-linktarget-");
  copyFileSync(shSource, join(elsewhere, "gdd"));
  const setups = {
    file: (target) => writeFileSync(join(target, "gdd"), "#!/bin/sh\n# my own build tool\n"),
    "marker on the wrong line": (target) => writeFileSync(join(target, "gdd"), `${SHORTCUTS.gdd.marker}\n#!/bin/sh\n`),
    directory: (target) => { mkdirSync(join(target, "gdd")); writeFileSync(join(target, "gdd/keep"), "x"); },
    "symlink to GDD's own script": (target) => {
      if (IS_WIN) symlinkSync(elsewhere, join(target, "gdd"), "junction");
      else symlinkSync(join(elsewhere, "gdd"), join(target, "gdd"));
    },
    "dangling symlink": (target) => {
      if (IS_WIN) {
        const missingDir = tempDir(t, "gdd-shortcut-dangling-");
        symlinkSync(missingDir, join(target, "gdd"), "junction");
        rmSync(missingDir, { recursive: true, force: true });
      } else {
        symlinkSync(join(elsewhere, "missing"), join(target, "gdd"));
      }
    },
  };
  for (const [label, setup] of Object.entries(setups)) {
    const target = tempDir(t, "gdd-shortcut-clash-");
    setup(target);
    const before = lstatSync(join(target, "gdd"));
    const snapshot = before.isSymbolicLink() ? readlinkSync(join(target, "gdd"))
      : before.isDirectory() ? readdirSync(join(target, "gdd")) : readFileSync(join(target, "gdd"));
    const result = install(target, zipPath);
    assert.equal(result.status, 0, `${label}: exit code`);
    assert.equal(result.ok, true, label);
    const after = lstatSync(join(target, "gdd"));
    assert.equal(after.mode, before.mode, `${label}: mode`);
    const now = after.isSymbolicLink() ? readlinkSync(join(target, "gdd"))
      : after.isDirectory() ? readdirSync(join(target, "gdd")) : readFileSync(join(target, "gdd"));
    assert.deepEqual(now, snapshot, `${label}: left byte for byte`);
    assert.deepEqual(result.skipped.filter((s) => s.reason === "shortcut_clash"), [{ path: "gdd", reason: "shortcut_clash" }], label);
    assert.deepEqual(result.warnings.map((w) => [w.code, w.path]), [["shortcut_clash", "gdd"]], label);
    assert.equal(result.stderr, "warning: gdd exists and is not GDD's shortcut; ./gdd was not installed. Move it and re-run gdd install.\n", label);
    for (const name of files.filter((f) => f !== "gdd" && !f.startsWith(".gdd/") && !f.endsWith("bundle.json"))) {
      if (result.skipped.some((s) => s.path === name)) continue;
      assert.ok(result.written.includes(name), `${label}: ${name} installed`);
    }
    assert.deepEqual(readFileSync(join(target, "gdd.cmd")), readFileSync(cmdSource), `${label}: gdd.cmd still installed`);
  }
});

// verifies: B-c824e9b4, B-28cc5a0d
test("gdd.cmd follows the same rule, and its marker line may end in CRLF or LF", (t) => {
  const dir = tempDir(t, "gdd-shortcut-own-");
  const path = join(dir, "gdd.cmd");
  writeFileSync(path, `@echo off\r\n${SHORTCUTS["gdd.cmd"].marker}\r\n`);
  assert.equal(shortcutOwnership(path, "gdd.cmd"), "ours");
  writeFileSync(path, `@echo off\n${SHORTCUTS["gdd.cmd"].marker}\n`);
  assert.equal(shortcutOwnership(path, "gdd.cmd"), "ours");
  writeFileSync(path, `@echo off\r\n${SHORTCUTS["gdd.cmd"].marker} \r\n`);
  assert.equal(shortcutOwnership(path, "gdd.cmd"), "clash", "a trailing space is not the marker");
  writeFileSync(path, `@echo off\r\nREM my own script\r\n`);
  assert.equal(shortcutOwnership(path, "gdd.cmd"), "clash");
  writeFileSync(path, "");
  assert.equal(shortcutOwnership(path, "gdd.cmd"), "clash", "an empty file has no marker");
  assert.equal(shortcutOwnership(join(dir, "absent"), "gdd"), "absent");
});

// verifies: B-c824e9b4, B-28cc5a0d
test("a root gdd whose marker line ends in CRLF is GDD's own, and one without the marker still clashes", (t) => {
  const dir = tempDir(t, "gdd-shortcut-own-crlf-");
  const path = join(dir, "gdd");
  // A Git for Windows checkout with core.autocrlf writes the built bytes with CRLF for LF.
  writeFileSync(path, readFileSync(shSource, "utf8").replace(/\r\n/g, "\n").replace(/\n/g, "\r\n"));
  assert.equal(shortcutOwnership(path, "gdd"), "ours");
  writeFileSync(path, `#!/bin/sh\n${SHORTCUTS.gdd.marker}\n`);
  assert.equal(shortcutOwnership(path, "gdd"), "ours");
  writeFileSync(path, `#!/bin/sh\r\n# my own gdd script\r\n`);
  assert.equal(shortcutOwnership(path, "gdd"), "clash", "a file without the marker line is not GDD's");
  writeFileSync(path, `#!/bin/sh\r\n${SHORTCUTS.gdd.marker} \r\n`);
  assert.equal(shortcutOwnership(path, "gdd"), "clash", "a trailing space is not the marker");
  writeFileSync(path, `#!/bin/sh\n${SHORTCUTS.gdd.marker}\r`);
  assert.equal(shortcutOwnership(path, "gdd"), "clash", "a lone CR with no LF after it is not a line ending");
});

/* ------------------------------------------------ surfaces and distribution paths */

// verifies: B-f487245e
test("shortcutDrift names a root copy that is missing, stale, or not executable, and nothing when equal", (t) => {
  const root = tempDir(t, "gdd-shortcut-drift-");
  assert.deepEqual(shortcutDrift(processRoot, root).map((d) => [d.path, d.reason]), [["gdd", "missing"], ["gdd.cmd", "missing"]]);
  copyFileSync(shSource, join(root, "gdd"));
  chmodSync(join(root, "gdd"), 0o644);
  writeFileSync(join(root, "gdd.cmd"), "stale");
  assert.deepEqual(
    shortcutDrift(processRoot, root).map((d) => [d.path, d.reason]),
    IS_WIN ? [["gdd.cmd", "stale"]] : [["gdd", "not_executable"], ["gdd.cmd", "stale"]],
  );
  if (IS_WIN) {
    assert.deepEqual(shortcutDrift(processRoot, root, { platform: "linux" }).map((d) => [d.path, d.reason]), [["gdd", "not_executable"], ["gdd.cmd", "stale"]]);
  }
  chmodSync(join(root, "gdd"), 0o755);
  copyFileSync(cmdSource, join(root, "gdd.cmd"));
  assert.deepEqual(shortcutDrift(processRoot, root), []);
});

// verifies: B-f487245e
test("on win32 a root gdd without its execute bit is not drift; on every other platform it is", (t) => {
  const root = tempDir(t, "gdd-shortcut-mode-");
  copyFileSync(shSource, join(root, "gdd"));
  copyFileSync(cmdSource, join(root, "gdd.cmd"));
  chmodSync(join(root, "gdd"), 0o644);
  assert.deepEqual(shortcutDrift(processRoot, root, { platform: "win32" }), [], "a Windows checkout carries no execute bit");
  for (const platform of ["linux", "darwin", "freebsd"]) {
    assert.deepEqual(shortcutDrift(processRoot, root, { platform }).map((d) => [d.path, d.reason]), [["gdd", "not_executable"]], platform);
  }
  writeFileSync(join(root, "gdd"), "stale");
  assert.deepEqual(shortcutDrift(processRoot, root, { platform: "win32" }).map((d) => [d.path, d.reason]), [["gdd", "stale"]], "win32 still reports content drift");
});

// verifies: B-f487245e
test("shortcutDrift treats a root copy that differs only by CRLF for LF as current, and any other difference as stale", (t) => {
  const root = tempDir(t, "gdd-shortcut-crlf-");
  const toCrlf = (path) => readFileSync(path, "utf8").replace(/\r\n/g, "\n").replace(/\n/g, "\r\n");
  writeFileSync(join(root, "gdd"), toCrlf(shSource));
  chmodSync(join(root, "gdd"), 0o755);
  writeFileSync(join(root, "gdd.cmd"), readFileSync(cmdSource, "utf8").replace(/\r\n/g, "\n"));
  assert.deepEqual(shortcutDrift(processRoot, root), [], "a checkout that only converted line endings is not drift");
  writeFileSync(join(root, "gdd"), `${toCrlf(shSource)}echo extra\r\n`);
  writeFileSync(join(root, "gdd.cmd"), toCrlf(cmdSource).replace("REM", "rem"));
  assert.deepEqual(shortcutDrift(processRoot, root).map((d) => [d.path, d.reason]), [["gdd", "stale"], ["gdd.cmd", "stale"]]);
  writeFileSync(join(root, "gdd"), `${readFileSync(shSource, "utf8")}\r`);
  copyFileSync(cmdSource, join(root, "gdd.cmd"));
  assert.deepEqual(shortcutDrift(processRoot, root).map((d) => d.path), ["gdd"], "a lone CR not before LF is a real difference");
});

// verifies: B-f487245e, B-34b30cc0
test("the process source's own root gdd and gdd.cmd equal the shortcut source", () => {
  // An adopter's root gdd may be its own, which install deliberately keeps.
  if (repoKind(repoRoot).kind !== "process_source") return;
  assert.deepEqual(shortcutDrift(processRoot, repoRoot), []);
});

// verifies: B-154c1b4f
test("the distribution-skip list names the root gdd and gdd.cmd", () => {
  const { files } = distributionPathPrefixes(processRoot);
  assert.ok(files.includes("gdd") && files.includes("gdd.cmd"));
});

/* --------------------------------------------------------- docs (SC-0006) */

// verifies: B-782a46ed, B-34b30cc0
test("rendered surfaces and README spell controller invocations ./gdd", () => {
  const offenders = [];
  for (const [path, content] of Object.entries(renderSurfaces(processRoot))) {
    if (content.includes("node .gdd-controller/gdd.mjs")) offenders.push(path);
  }
  // README.md is the process source's; an adopter's is its own business.
  if (repoKind(repoRoot).kind === "process_source"
    && readFileSync(join(repoRoot, "README.md"), "utf8").includes("node .gdd-controller/gdd.mjs")) offenders.push("README.md");
  assert.deepEqual(offenders, []);
  const appSkill = renderSurfaces(processRoot)[".claude/skills/ro/SKILL.md"];
  assert.match(appSkill, /\.\/gdd app/);
});

// verifies: B-782a46ed
test("gdd help opens with the shortcut line", () => {
  const help = run(NODE, [controller, "help"]);
  assert.equal(help.stdout.split("\n")[0], "Shortcut: ./gdd <command> from the repository root (gdd.cmd on Windows).");
});

/* --------------------------------------------------------------- app (SC-0005) */

// verifies: B-18250656
test("./gdd app starts this repository's app, reuses it on a second call, and refuses a port held by anything else", async (t) => {
  const { zipPath } = packagedZip(t);
  const adopter = tempDir(t, "gdd-shortcut-app-");
  assert.equal(install(adopter, zipPath).ok, true);
  if (IS_WIN) copyLfSh(shSource, join(adopter, "gdd"));
  const port = await freePort();

  const started = spawnShortcut(join(adopter, "gdd"), ["app", "--no-open", "--port", String(port)], { cwd: adopter });
  let otherApp = null;
  let foreign = null;
  try {
    const ready = await waitForReady(started, "./gdd app");
    assert.equal(ready.url, `http://127.0.0.1:${port}`);
    const identity = await (await fetch(`http://127.0.0.1:${port}/api/identity`)).json();
    assert.deepEqual(identity, { app: "gdd-app", workspace: adopter });

    const second = await runShortcutAsync(join(adopter, "gdd"), ["app", "--no-open", "--port", String(port)], { cwd: join(adopter, ".gdd") });
    assert.equal(second.status, 0, second.stderr);
    assert.equal(second.stdout, `http://127.0.0.1:${port}/\n`);
    assert.equal(started.exitCode, null, "the first server is still the one serving");
    const padded = await runShortcutAsync(join(adopter, "gdd"), ["app", "--no-open", "--port", String(port).padStart(8, "0")], { cwd: adopter });
    assert.equal(padded.status, 0, `a zero-padded port is the same port: ${padded.stderr}`);
    assert.equal(padded.stdout, `http://127.0.0.1:${port}/\n`);

    // Another workspace's app on the port.
    const other = tempDir(t, "gdd-shortcut-other-");
    assert.equal(install(other, zipPath).ok, true);
    if (IS_WIN) copyLfSh(shSource, join(other, "gdd"));
    const otherPort = await freePort();
    otherApp = spawn(NODE, [join(other, ".gdd-app/bin/gdd-app.mjs"), "--workspace", other, "--no-open", "--port", String(otherPort)]);
    await waitForReady(otherApp, "other app");
    const busy = await runShortcutAsync(join(adopter, "gdd"), ["app", "--no-open", "--port", String(otherPort)]);
    assert.equal(busy.status, 3);
    assert.equal(busy.stdout, "");
    assert.equal(busy.stderr, `gdd: port ${otherPort} is in use by another GDD workspace at ${other}; pass --port to choose another.\n`);
    const busyPadded = await runShortcutAsync(join(adopter, "gdd"), ["app", "--no-open", "--port", `0${otherPort}`]);
    assert.equal(busyPadded.status, 3, "a zero-padded port held by another workspace is refused too");

    // Something that is not a GDD app at all.
    foreign = createServer((request, response) => { response.writeHead(404); response.end("nope"); });
    await new Promise((done) => foreign.listen(0, "127.0.0.1", done));
    const foreignPort = foreign.address().port;
    const refused = await runShortcutAsync(join(adopter, "gdd"), ["app", "--no-open", "--port", String(foreignPort)]);
    assert.equal(refused.status, 3);
    assert.equal(refused.stderr, `gdd: port ${foreignPort} is in use by a non-GDD process; pass --port to choose another.\n`);
  } finally {
    if (foreign) await new Promise((done) => foreign.close(done));
    if (otherApp) await stopChild(otherApp);
    await stopChild(started);
  }
});

// verifies: B-18250656
test("./gdd app in a repository without .gdd-app exits 3", (t) => {
  const root = echoRepo(t);
  const result = runShortcut(join(root, "gdd"), ["app", "--no-open"]);
  assert.equal(result.status, 3);
  assert.equal(result.stderr, "gdd: this repository has no control surface (.gdd-app).\n");
  const notApp = runShortcut(join(root, "gdd"), ["App"]);
  assert.deepEqual(JSON.parse(notApp.stdout).argv.slice(0, -1).concat(normWinPath(JSON.parse(notApp.stdout).argv.at(-1))), ["App", "--workspace", normWinPath(root)], "only the exact word app is the wrapper verb");
});

// verifies: B-f487245e
test("gdd.cmd computes GDD_IMPORT via pathToFileURL(process.env.GDD_GUARD) and preserves CRLF line endings", () => {
  const cmdSource = readFileSync(join(processRoot, "shortcut/gdd.cmd"), "utf8");
  const rootCmd = readFileSync(join(processRoot, "..", "gdd.cmd"), "utf8");
  assert.equal(cmdSource, rootCmd);
  assert.ok(!/(^|[^\r])\n/.test(cmdSource), "gdd.cmd must keep CRLF line endings");
  assert.match(cmdSource, /pathToFileURL\(process\.env\.GDD_GUARD\)\.href/);
  assert.doesNotMatch(cmdSource, /--import=file:\/\/\/%GDD_ROOT%/);
});

// verifies: B-e5cfcea3, B-f487245e, B-38dc0d7d
test("readShortcuts emits canonical LF for gdd (preserving bare CR) and CRLF for gdd.cmd regardless of checkout EOL", (t) => {
  const tree = tempDir(t, "gdd-read-shortcuts-");
  mkdirSync(join(tree, "shortcut"), { recursive: true });
  const shBody = readFileSync(shSource, "utf8").replace(/\r\n/g, "\n");
  const cmdBody = readFileSync(cmdSource, "utf8").replace(/\r\n/g, "\n");
  writeFileSync(join(tree, "shortcut/gdd.sh"), `${shBody.replace(/\n/g, "\r\n")}# bare\rnote\r\n`, "utf8");
  writeFileSync(join(tree, "shortcut/gdd.cmd"), `${cmdBody}REM bare\rnote\n`, "utf8");
  const out = readShortcuts(tree);
  assert.equal(out.gdd.toString("utf8"), `${shBody}# bare\rnote\n`);
  assert.equal(out["gdd.cmd"].toString("utf8"), `${cmdBody.replace(/\n/g, "\r\n")}REM bare\rnote\r\n`);
});
