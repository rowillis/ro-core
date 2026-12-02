// Process designer: Rodney Willis
// POSIX OS platform adapter strategy (darwin, linux, freebsd, openbsd, netbsd, sunos, aix).
import { accessSync, constants, statSync } from "node:fs";
import { posix } from "node:path";

// governs: B-c304a7db, B-e66944f0
function defaultPosixExecutable(path) {
  try {
    if (!statSync(path).isFile()) return false;
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** Build the POSIX platform strategy for a validated `hostPlatform`. */
// governs: B-0f0d402e, B-f5280d54, B-e5cfcea3, B-c304a7db, B-e66944f0
export function createPosixStrategy(hostPlatform = "linux") {
  return {
    kind: "posix",
    hostPlatform,
    pathSep: "/",
    pathDelimiter: ":",
    path: posix,
    hideDetachedConsole: false,
    executableAccessMode: constants.X_OK,
    supportsDirectorySync: true,
    retriesDirRenameLocks: false,
    checkShortcutExecuteBit: true,
    envLookup(env, name) {
      if (!env || typeof env !== "object") return undefined;
      return Object.hasOwn(env, name) ? env[name] : undefined;
    },
    startupEnvKey(key) {
      return String(key);
    },
    pathEntries(env) {
      return String(env && typeof env === "object" && env.PATH !== undefined ? env.PATH : "").split(":");
    },
    pathextExtensions() {
      return [""];
    },
    isDirectCommandPath(word) {
      return typeof word === "string" && word.includes("/");
    },
    sameCanonicalPath(a, b) {
      return typeof a === "string" && typeof b === "string" && a === b;
    },
    isPurePathCall(method, args) {
      if (method === "resolve") {
        return args.some((value) => typeof value === "string" && posix.isAbsolute(value));
      }
      if (method === "relative") {
        return args.length === 2 && args.every((value) => typeof value === "string" && posix.isAbsolute(value));
      }
      return true;
    },
    foldPath(normalized) {
      return /^[a-zA-Z]:\//.test(normalized) ? normalized.toLowerCase() : normalized;
    },
    resolveCommand(name, { env = process.env, isFile, isExecutable } = {}) {
      if (typeof name !== "string" || name.length === 0 || /[\0\r\n]/.test(name)) return null;
      const check = typeof isExecutable === "function"
        ? isExecutable
        : typeof isFile === "function"
          ? isFile
          : defaultPosixExecutable;
      if (name.includes("/")) return check(name) ? name : null;
      if (!env || typeof env !== "object" || typeof env.PATH !== "string") return null;
      for (const dir of env.PATH.split(":")) {
        const candidate = dir ? posix.join(dir, name) : name;
        if (check(candidate)) return candidate;
      }
      return null;
    },
    shellEnv(baseEnv = process.env) {
      return { ...baseEnv };
    },
    browserCommand(url) {
      if (hostPlatform === "darwin") return ["open", [url]];
      return ["xdg-open", [url]];
    },
    supportsCodexReviewProfile() {
      return hostPlatform === "darwin" || hostPlatform === "linux";
    },
    defaultTestConcurrency(cpuCount) {
      return Math.max(1, cpuCount - 1);
    },
    subprocessTimeoutMs(baseMs) {
      return baseMs;
    },
  };
}
