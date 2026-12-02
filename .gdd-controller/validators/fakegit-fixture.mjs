// Process designer: Rodney Willis
// Shared Git Bash and fake-git fixture helpers for Windows and POSIX tests.
import { fixtureDir } from "./fixture-temp.mjs";
import { chmodSync, existsSync, mkdirSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import childProcess, { execFileSync } from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { delimiter, dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

import { windowsPathEntries } from "../lib/models.mjs";
import { testShell } from "../lib/run.mjs";

// governs: none
const IS_WIN = process.platform === "win32";

/** Canonical Git for Windows `bash.exe` path via `run.mjs:testShell` (or `/bin/bash` off win32). */
// governs: none
export function windowsGitBash(env = process.env) {
  if (!IS_WIN) return existsSync("/bin/bash") ? "/bin/bash" : "bash";
  return testShell("true", { env }).file;
}

/** Walk up from `bash.exe` to the Git for Windows install root. */
// governs: none
export function windowsGitInstall(env = process.env) {
  if (!IS_WIN) return null;
  let cur = dirname(windowsGitBash(env));
  while (cur && cur !== dirname(cur)) {
    if (existsSync(join(cur, "usr", "bin", "sh.exe")) || existsSync(join(cur, "cmd", "git.exe"))) return cur;
    cur = dirname(cur);
  }
  return dirname(dirname(windowsGitBash(env)));
}

/** Git for Windows `usr/bin/sh.exe` (preserves caller PATH unlike `bin/sh.exe`), else `bin/sh.exe`. */
// governs: none
export function windowsPosixSh(env = process.env) {
  if (!IS_WIN) return "/bin/sh";
  const root = windowsGitInstall(env);
  const usrSh = join(root, "usr", "bin", "sh.exe");
  return existsSync(usrSh) ? usrSh : join(root, "bin", "sh.exe");
}

// governs: none
function nonEmptyRegularFile(path) {
  try {
    const stat = statSync(path);
    return stat.isFile() && stat.size > 0;
  } catch {
    return false;
  }
}

/** Locate the real `git` executable beside the resolved Git install or on PATH (skipping 0-byte shims). */
// governs: none
export function windowsRealGit(env = process.env) {
  if (!IS_WIN) return execFileSync("which", ["git"], { encoding: "utf8", env }).trim();
  const root = windowsGitInstall(env);
  for (const rel of [["cmd", "git.exe"], ["bin", "git.exe"], ["mingw64", "bin", "git.exe"], ["ucrt64", "bin", "git.exe"], ["usr", "bin", "git.exe"]]) {
    const candidate = join(root, ...rel);
    if (nonEmptyRegularFile(candidate)) return candidate;
  }
  for (const entry of windowsPathEntries(env)) {
    const candidate = join(entry, "git.exe");
    if (nonEmptyRegularFile(candidate)) return candidate;
  }
  return execFileSync("where.exe", ["git"], { encoding: "utf8", env }).split(/\r?\n/).map((line) => line.trim()).find(Boolean);
}

/**
 * Create a fake `git` wrapper ahead of the real `git` executable.
 * `script` may be a shell snippet string or `(realGitPosix) => string`.
 */
// governs: none
export function createFakeGit(script, { prefix = "gdd-fakegit-", env = process.env, root = null, bin = null } = {}) {
  const dir = root ?? fixtureDir(prefix);
  const binDir = bin ?? dir;
  mkdirSync(binDir, { recursive: true });
  const scriptFile = join(binDir, "git");
  const realGit = windowsRealGit(env).replace(/\\/g, "/");
  const body = typeof script === "function" ? script(realGit) : script;
  writeFileSync(scriptFile, `#!/bin/sh\n${body}\nexec "${realGit}" "$@"\n`);

  if (IS_WIN) {
    const bash = windowsGitBash(env);
    const scriptPosix = scriptFile.replace(/\\/g, "/");
    const preload = join(dir, "fakegit-preload.mjs");
    writeFileSync(preload, [
      `import childProcess from "node:child_process";`,
      `import { syncBuiltinESMExports } from "node:module";`,
      `const isGit = (cmd) => /(?:^|[\\\\/])git(?:\\.exe)?$/i.test(String(cmd));`,
      `const origSpawnSync = childProcess.spawnSync;`,
      `const origExecFileSync = childProcess.execFileSync;`,
      `childProcess.spawnSync = function wrappedSpawnSync(command, args, options) {`,
      `  if (isGit(command)) return origSpawnSync.call(this, ${JSON.stringify(bash)}, [${JSON.stringify(scriptPosix)}, ...(Array.isArray(args) ? args : [])], options);`,
      `  return origSpawnSync.call(this, command, args, options);`,
      `};`,
      `childProcess.execFileSync = function wrappedExecFileSync(command, args, options) {`,
      `  if (isGit(command)) return origExecFileSync.call(this, ${JSON.stringify(bash)}, [${JSON.stringify(scriptPosix)}, ...(Array.isArray(args) ? args : [])], options);`,
      `  return origExecFileSync.call(this, command, args, options);`,
      `};`,
      `syncBuiltinESMExports();`,
    ].join("\n"));
    const childEnv = {
      ...env,
      NODE_OPTIONS: [env.NODE_OPTIONS, `--import=${pathToFileURL(preload).href}`].filter(Boolean).join(" "),
    };
    const installInProcess = () => {
      const isGit = (cmd) => /(?:^|[\\/])git(?:\.exe)?$/i.test(String(cmd));
      const origSpawnSync = childProcess.spawnSync;
      const origExecFileSync = childProcess.execFileSync;
      childProcess.spawnSync = function wrappedSpawnSync(command, args, options) {
        if (isGit(command)) return origSpawnSync.call(this, bash, [scriptPosix, ...(Array.isArray(args) ? args : [])], options);
        return origSpawnSync.call(this, command, args, options);
      };
      childProcess.execFileSync = function wrappedExecFileSync(command, args, options) {
        if (isGit(command)) return origExecFileSync.call(this, bash, [scriptPosix, ...(Array.isArray(args) ? args : [])], options);
        return origExecFileSync.call(this, command, args, options);
      };
      syncBuiltinESMExports();
      return () => {
        childProcess.spawnSync = origSpawnSync;
        childProcess.execFileSync = origExecFileSync;
        syncBuiltinESMExports();
      };
    };
    return { dir, wrapper: scriptFile, env: childEnv, installInProcess };
  }

  chmodSync(scriptFile, 0o755);
  const childEnv = { ...env, PATH: `${binDir}${delimiter}${env.PATH}` };
  const installInProcess = () => {
    const originalPath = process.env.PATH;
    process.env.PATH = `${binDir}${delimiter}${originalPath}`;
    return () => {
      process.env.PATH = originalPath;
    };
  };
  return { dir, wrapper: scriptFile, env: childEnv, installInProcess };
}

/** Return a copy of `env` with `PATH` set once across case variants on Windows. */
// governs: none
export function withPath(env, pathValue) {
  const out = { ...env };
  if (IS_WIN) {
    for (const key of Object.keys(out)) {
      if (key.toUpperCase() === "PATH") delete out[key];
    }
  }
  out.PATH = pathValue;
  return out;
}

/**
 * Populate `bin` with isolated POSIX tool links on POSIX or a `node` wrapper +
 * real git/MSYS usr/bin PATH dirs on Windows (never exposing provider CLIs).
 */
// governs: none
export function populateToolBin(bin, tools = ["node", "bash", "sh", "sleep", "tee", "rm", "mkdir", "git", "env", "cat"], env = process.env) {
  if (!IS_WIN) {
    for (const tool of tools) {
      const found = execFileSync("/bin/sh", ["-c", `command -v ${tool}`], { encoding: "utf8", env }).trim();
      if (found) symlinkSync(found, join(bin, tool));
    }
    return [bin];
  }
  const nodePosix = process.execPath.replace(/\\/g, "/");
  writeFileSync(join(bin, "node"), `#!/bin/sh\nexec "${nodePosix}" "$@"\n`);
  writeFileSync(join(bin, "node.cmd"), `@echo off\r\n"${process.execPath}" %*\r\n`);
  const gitRoot = windowsGitInstall(env);
  const dirs = [bin];
  for (const dir of [dirname(windowsRealGit(env)), join(gitRoot, "usr", "bin")]) {
    if (dir && existsSync(dir) && !dirs.includes(dir)) dirs.push(dir);
  }
  return dirs;
}
