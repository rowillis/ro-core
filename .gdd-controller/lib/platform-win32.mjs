// Process designer: Rodney Willis
// Windows (win32) OS platform adapter strategy.
import { constants, statSync } from "node:fs";
import { join, posix, win32 } from "node:path";
import { fail } from "./core.mjs";
import { hostPlatformAdapter, resolvePlatformAdapter } from "./platform.mjs";

// governs: B-c304a7db, B-e66944f0
export const DEFAULT_PATHEXT = ".COM;.EXE;.BAT;.CMD";

// Default native Windows test concurrency ceiling (bounded within [6, 12]).
// governs: B-e66944f0
export const WIN32_TEST_CONCURRENCY_CAP = 8;

// governs: B-c304a7db, B-09631020, B-e66944f0
export function regularFile(path) {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

// governs: B-c304a7db, B-fb64c266, B-e66944f0
export function winEnvLookup(env, name) {
  if (!env || typeof env !== "object") return undefined;
  if (env[name] !== undefined) return env[name];
  const upper = name.toUpperCase();
  const key = Object.keys(env).find((candidate) => candidate.toUpperCase() === upper && env[candidate] !== undefined);
  return key === undefined ? undefined : env[key];
}

// governs: B-c304a7db, B-9eb0f797, B-6f8ed47f, B-09631020, B-e66944f0
export function winPathEntries(env) {
  return String(winEnvLookup(env, "PATH") || "").split(";")
    .map((entry) => entry.trim().replace(/^"(.*)"$/, "$1"))
    .filter((dir) => dir !== "");
}

// governs: B-c304a7db, B-e66944f0
export function winPathextExtensions(env, override) {
  const raw = override !== undefined ? override : winEnvLookup(env, "PATHEXT");
  return String(raw || DEFAULT_PATHEXT).split(";")
    .map((item) => item.trim())
    .filter((item) => /^\.[^\s."\\/:*?<>|]+$/.test(item));
}

// governs: B-9eb0f797, B-6f8ed47f, B-09631020, B-e66944f0
function isExcludedWindowsBashDir(entry, system32) {
  const dir = win32.normalize(entry).replace(/\\+$/, "").toLowerCase();
  if (system32 && (dir === system32 || dir.startsWith(`${system32}\\`))) return true;
  return dir === "windowsapps" || dir.endsWith("\\windowsapps");
}

// governs: B-9eb0f797, B-6f8ed47f, B-09631020, B-e66944f0
function isWindowsAppsShim(candidate) {
  const norm = win32.normalize(candidate).toLowerCase();
  return norm.endsWith("\\windowsapps\\bash.exe") || norm.endsWith("\\windowsapps\\bash");
}

// governs: B-9eb0f797, B-6f8ed47f, B-09631020, B-e66944f0
function bashPathOps(entry, hostAdapter) {
  const host = hostAdapter ? resolvePlatformAdapter(hostAdapter) : hostPlatformAdapter();
  return host.kind !== "win32" && typeof entry === "string" && entry.startsWith("/") && !entry.includes("\\")
    ? posix
    : win32;
}

// governs: B-9eb0f797, B-6f8ed47f, B-09631020, B-e66944f0
function isAbsoluteWinPathEntry(entry) {
  return typeof entry === "string" && (WIN32_DRIVE_OR_UNC.test(entry) || entry.startsWith("/"));
}

// governs: B-9eb0f797, B-6f8ed47f, B-09631020, B-e66944f0
function resolveWindowsBash(env, checkFile, hostAdapter) {
  const entries = winPathEntries(env).filter(isAbsoluteWinPathEntry);
  for (const entry of entries) {
    const ops = bashPathOps(entry, hostAdapter);
    if (!checkFile(ops.join(entry, "git.exe"))) continue;
    for (const install of [ops.dirname(entry), ops.dirname(ops.dirname(entry)), ops.dirname(ops.dirname(ops.dirname(entry)))]) {
      const bash = ops.join(install, "bin", "bash.exe");
      if (checkFile(bash)) return bash;
    }
  }
  const programFiles = winEnvLookup(env, "ProgramFiles") ?? "";
  if (programFiles) {
    const bash = bashPathOps(programFiles, hostAdapter).join(programFiles, "Git", "bin", "bash.exe");
    if (checkFile(bash)) return bash;
  }
  const systemRoot = winEnvLookup(env, "SystemRoot") ?? "";
  const system32 = systemRoot ? win32.join(systemRoot, "System32").toLowerCase() : null;
  for (const entry of entries) {
    if (isExcludedWindowsBashDir(entry, system32)) continue;
    const bash = bashPathOps(entry, hostAdapter).join(entry, "bash.exe");
    if (checkFile(bash)) return bash;
  }
  return null;
}

// governs: B-0f0d402e, B-f5280d54, B-e5cfcea3, B-c304a7db, B-fb64c266, B-9eb0f797, B-6f8ed47f, B-09631020, B-e66944f0
const WIN32_DRIVE_OR_UNC = /^(?:[A-Za-z]:[\\/]|\\\\)/;
// governs: B-08bf4e79, B-a3669d30, B-5128306f, B-e66944f0
const WIN32_ROOTED = /^[\\/](?![\\/])/;

/** Build the Win32 platform strategy. */
// governs: B-0f0d402e, B-f5280d54, B-e5cfcea3, B-c304a7db, B-fb64c266, B-9eb0f797, B-6f8ed47f, B-09631020, B-e66944f0
export function createWin32Strategy() {
  return {
    kind: "win32",
    hostPlatform: "win32",
    pathSep: "\\",
    pathDelimiter: ";",
    path: win32,
    hideDetachedConsole: true,
    executableAccessMode: constants.F_OK,
    supportsDirectorySync: false,
    retriesDirRenameLocks: true,
    checkShortcutExecuteBit: false,
    envLookup: winEnvLookup,
    startupEnvKey(key) {
      return String(key).toUpperCase();
    },
    pathEntries: winPathEntries,
    pathextExtensions(env, override) {
      return ["", ...winPathextExtensions(env, override)];
    },
    isDirectCommandPath(word) {
      return typeof word === "string" && (word.includes("/") || word.includes("\\") || /^[A-Za-z]:/.test(word));
    },
    sameCanonicalPath(a, b) {
      return typeof a === "string" && typeof b === "string"
        && a.replaceAll("/", "\\").toLowerCase() === b.replaceAll("/", "\\").toLowerCase();
    },
    isPurePathCall(method, args) {
      if (method === "resolve") {
        let lastAbs = -1;
        for (let i = 0; i < args.length; i += 1) {
          if (typeof args[i] === "string" && WIN32_DRIVE_OR_UNC.test(args[i])) lastAbs = i;
        }
        return lastAbs >= 0 && args.slice(lastAbs + 1).every((value) => typeof value === "string" && !/^(?:[A-Za-z]:|[\\/])/.test(value));
      }
      if (method === "relative") {
        return args.length === 2 && (
          args.every((value) => typeof value === "string" && WIN32_DRIVE_OR_UNC.test(value))
          || args.every((value) => typeof value === "string" && WIN32_ROOTED.test(value))
        );
      }
      return true;
    },
    foldPath(normalized) {
      return normalized.toLowerCase();
    },
    resolveCommand(name, options = {}) {
      if (!options || typeof options !== "object" || Array.isArray(options)) {
        fail("invalid_value", "resolveCommand options must be an object", { options });
      }
      const { env = process.env, isFile, pathext, hostAdapter: rawHostAdapter } = options;
      const hostAdapter = Object.hasOwn(options, "hostAdapter") ? resolvePlatformAdapter(rawHostAdapter) : null;
      if (typeof name !== "string" || name.length === 0 || /[\0\r\n]/.test(name)) return null;
      const checkFile = typeof isFile === "function" ? isFile : regularFile;
      const joinPath = typeof isFile === "function" ? win32.join : join;
      const lowerName = name.toLowerCase();
      if (lowerName === "bash" || lowerName === "bash.exe") {
        return resolveWindowsBash(env, checkFile, hostAdapter);
      }
      const extensions = winPathextExtensions(env, pathext);
      const candidatesFor = (base) => [base, ...extensions.flatMap((ext) => [base + ext, base + ext.toLowerCase()])];
      const direct = name.includes("/") || name.includes("\\") || /^[a-zA-Z]:/.test(name);
      if (direct) {
        for (const candidate of candidatesFor(name)) {
          if (!isWindowsAppsShim(candidate) && checkFile(candidate)) return candidate;
        }
        return null;
      }
      for (const dir of winPathEntries(env)) {
        for (const suffix of candidatesFor(name)) {
          const candidate = joinPath(dir, suffix);
          if (!isWindowsAppsShim(candidate) && checkFile(candidate)) return candidate;
        }
      }
      return null;
    },
    shellEnv(baseEnv = process.env) {
      const out = { ...baseEnv };
      if (winEnvLookup(out, "MSYS2_ARG_CONV_EXCL") === undefined) {
        out.MSYS2_ARG_CONV_EXCL = "*";
      }
      return out;
    },
    browserCommand(url) {
      return ["cmd", ["/c", "start", "", url]];
    },
    supportsCodexReviewProfile() {
      return false;
    },
    defaultTestConcurrency(cpuCount) {
      return Math.max(1, Math.min(WIN32_TEST_CONCURRENCY_CAP, cpuCount - 1));
    },
    subprocessTimeoutMs(baseMs) {
      return baseMs * 2;
    },
  };
}
