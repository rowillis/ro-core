// Process designer: Rodney Willis
// Flat injectable OS platform adapter contract.
import { availableParallelism } from "node:os";
import { fail, slashPath } from "./core.mjs";
import { createPosixStrategy } from "./platform-posix.mjs";
import { createWin32Strategy } from "./platform-win32.mjs";

// governs: B-0f0d402e, B-f5280d54, B-e66944f0
export const POSIX_PLATFORMS = Object.freeze(["darwin", "linux", "freebsd", "openbsd", "netbsd", "sunos", "aix"]);

// governs: B-0f0d402e, B-f5280d54, B-e66944f0
export const PLATFORM_KINDS = Object.freeze(["posix", "win32"]);

// governs: B-0f0d402e, B-f5280d54, B-e66944f0
const POSIX_PLATFORM_SET = new Set(POSIX_PLATFORMS);
// governs: B-0f0d402e, B-f5280d54, B-e66944f0
const PLATFORM_KIND_SET = new Set(PLATFORM_KINDS);
// governs: B-e66944f0
const TARGET_OBJECT_KEYS = new Set(["kind", "hostPlatform"]);
// governs: B-e66944f0
const ADAPTER_CACHE = new Map();
// governs: B-e66944f0
const ADAPTER_INSTANCES = new Set();

// governs: B-e66944f0
function isPlainObject(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

// governs: B-e66944f0
function requirePositiveSafeInteger(value, label) {
  if (!Number.isSafeInteger(value) || value < 1) {
    fail("invalid_value", `${label} must be a positive safe integer`, { [label]: value });
  }
  return value;
}

/**
 * Map a host `process.platform` identifier to its closed platform kind
 * (`"posix"` or `"win32"`), refusing anything outside the closed set.
 */
// governs: B-0f0d402e, B-f5280d54, B-e66944f0
export function platformKind(...args) {
  const hostPlatform = args.length === 0 ? process.platform : args[0];
  if (hostPlatform === "win32") return "win32";
  if (typeof hostPlatform === "string" && POSIX_PLATFORM_SET.has(hostPlatform)) return "posix";
  fail("invalid_value", `unsupported host platform: ${String(hostPlatform)}`, { hostPlatform });
}

// governs: B-0f0d402e, B-f5280d54, B-e5cfcea3, B-1567e544, B-09631020, B-fb64c266, B-c304a7db, B-e66944f0
function buildAdapter(strategy) {
  const adapter = Object.freeze({
    kind: strategy.kind,
    hostPlatform: strategy.hostPlatform,
    pathSep: strategy.pathSep,
    pathDelimiter: strategy.pathDelimiter,
    path: strategy.path,
    executableAccessMode: strategy.executableAccessMode,
    supportsDirectorySync: strategy.supportsDirectorySync,
    retriesDirRenameLocks: strategy.retriesDirRenameLocks,
    checkShortcutExecuteBit: strategy.checkShortcutExecuteBit,
    envLookup: (env, name) => strategy.envLookup(env, name),
    startupEnvKey: (key) => strategy.startupEnvKey(key),
    pathEntries: (env) => strategy.pathEntries(env),
    pathextExtensions: (env, override) => strategy.pathextExtensions(env, override),
    isDirectCommandPath: (word) => strategy.isDirectCommandPath(word),
    sameCanonicalPath: (a, b) => strategy.sameCanonicalPath(a, b),
    isPurePathCall: (method, args) => strategy.isPurePathCall(method, args),
    normalizePath: (value) => slashPath(value, strategy.pathSep),
    insideRoots: (roots, candidatePath) => {
      if (!Array.isArray(roots) || typeof candidatePath !== "string" || candidatePath.length === 0 || candidatePath.includes("\0")) {
        return false;
      }
      const pathApi = strategy.path;
      const normCand = pathApi.normalize(strategy.foldPath(slashPath(candidatePath, strategy.pathSep)));
      const candAbs = pathApi.isAbsolute(normCand);
      return roots.some((root) => {
        if (typeof root !== "string" || root.length === 0 || root.includes("\0")) return false;
        const normBase = pathApi.normalize(strategy.foldPath(slashPath(root, strategy.pathSep)));
        if (pathApi.isAbsolute(normBase) !== candAbs) return false;
        const back = pathApi.relative(normBase, normCand);
        if (back === "") return true;
        return !pathApi.isAbsolute(back) && back !== ".." && !back.startsWith(`..${strategy.pathSep}`);
      });
    },
    resolveCommand: (name, options) => strategy.resolveCommand(name, options),
    shellEnv: (baseEnv = process.env) => {
      if (baseEnv === null || typeof baseEnv !== "object" || Array.isArray(baseEnv)) {
        fail("invalid_value", "shellEnv expects an environment object", { baseEnv });
      }
      return strategy.shellEnv(baseEnv);
    },
    browserCommand: (url) => strategy.browserCommand(url),
    supportsCodexReviewProfile: () => strategy.supportsCodexReviewProfile(),
    detachedSpawnOptions: (options = {}) => {
      if (!isPlainObject(options)) {
        fail("invalid_value", "detachedSpawnOptions expects a plain options object", { options });
      }
      if (options.detached !== undefined && typeof options.detached !== "boolean") {
        fail("invalid_value", "detachedSpawnOptions expects boolean detached when provided", { detached: options.detached });
      }
      if (options.windowsHide !== undefined && typeof options.windowsHide !== "boolean") {
        fail("invalid_value", "detachedSpawnOptions expects boolean windowsHide when provided", { windowsHide: options.windowsHide });
      }
      const next = { ...options };
      if (strategy.hideDetachedConsole && next.detached === true && next.windowsHide === undefined) {
        next.windowsHide = true;
      }
      return next;
    },
    defaultTestConcurrency: (...args) => {
      const cpuCount = args.length === 0 ? availableParallelism() : args[0];
      return strategy.defaultTestConcurrency(requirePositiveSafeInteger(cpuCount, "cpuCount"));
    },
    subprocessTimeoutMs: (...args) => {
      const baseMs = args.length === 0 ? undefined : args[0];
      requirePositiveSafeInteger(baseMs, "baseMs");
      const scaled = strategy.subprocessTimeoutMs(baseMs);
      if (!Number.isSafeInteger(scaled) || scaled < 1) {
        fail("invalid_value", "subprocessTimeoutMs exceeds safe integer range", { baseMs });
      }
      return scaled;
    },
  });
  return adapter;
}

// governs: B-0f0d402e, B-f5280d54, B-e5cfcea3, B-1567e544, B-09631020, B-fb64c266, B-c304a7db, B-e66944f0
function cachedAdapter(hostPlatform, createStrategy) {
  let adapter = ADAPTER_CACHE.get(hostPlatform);
  if (!adapter) {
    adapter = buildAdapter(createStrategy());
    ADAPTER_CACHE.set(hostPlatform, adapter);
    ADAPTER_INSTANCES.add(adapter);
  }
  return adapter;
}

/**
 * Create a POSIX or Win32 platform adapter from a closed kind (`"posix"`,
 * `"win32"`), a closed host platform string (`"darwin"`, `"linux"`, ...), or a
 * validated `{ kind?, hostPlatform? }` selector. Refuses unrecognized, empty,
 * or contradictory inputs with `invalid_value`.
 */
// governs: B-0f0d402e, B-f5280d54, B-e5cfcea3, B-1567e544, B-09631020, B-fb64c266, B-c304a7db, B-e66944f0
export function createPlatformAdapter(...args) {
  const target = args.length === 0 ? process.platform : args[0];
  if (typeof target === "string") {
    if (target === "win32") return cachedAdapter("win32", createWin32Strategy);
    if (target === "posix") return cachedAdapter("linux", () => createPosixStrategy("linux"));
    if (POSIX_PLATFORM_SET.has(target)) return cachedAdapter(target, () => createPosixStrategy(target));
    fail("invalid_value", `unsupported platform target: ${target}`, { target });
  }
  if (!isPlainObject(target)) {
    fail("invalid_value", `invalid platform target: ${String(target)}`, { target });
  }
  const keys = Object.keys(target);
  if (keys.length === 0) {
    fail("invalid_value", "platform target object must not be empty", { target });
  }
  const unknown = keys.filter((key) => !TARGET_OBJECT_KEYS.has(key));
  if (unknown.length > 0) {
    fail("invalid_value", `unexpected platform target key(s): ${unknown.join(", ")}`, { target, unknown });
  }
  const hasKind = Object.hasOwn(target, "kind");
  const hasHost = Object.hasOwn(target, "hostPlatform");
  if (hasKind && (typeof target.kind !== "string" || !PLATFORM_KIND_SET.has(target.kind))) {
    fail("invalid_value", `unsupported platform kind: ${String(target.kind)}`, { kind: target.kind });
  }
  if (hasHost && typeof target.hostPlatform !== "string") {
    fail("invalid_value", `unsupported host platform: ${String(target.hostPlatform)}`, { hostPlatform: target.hostPlatform });
  }
  const hostKind = hasHost ? platformKind(target.hostPlatform) : null;
  if (hasKind && hasHost && hostKind !== target.kind) {
    fail("invalid_value", `mismatched platform kind (${target.kind}) and hostPlatform (${target.hostPlatform})`, {
      kind: target.kind,
      hostPlatform: target.hostPlatform,
    });
  }
  const kind = hasKind ? target.kind : hostKind;
  if (kind === "win32") return cachedAdapter("win32", createWin32Strategy);
  const hostPlatform = hasHost ? target.hostPlatform : "linux";
  return cachedAdapter(hostPlatform, () => createPosixStrategy(hostPlatform));
}

/** Return an existing adapter instance as-is, or resolve a target selector. */
// governs: B-0f0d402e, B-ee026c9a, B-e5cfcea3, B-1567e544, B-09631020, B-406fadd1, B-4f4fdb6e, B-fb64c266, B-5128306f, B-8d4fc5be, B-8f1acf91, B-e66944f0
export function resolvePlatformAdapter(...args) {
  if (args.length === 0) return createPlatformAdapter();
  const target = args[0];
  return ADAPTER_INSTANCES.has(target) ? target : createPlatformAdapter(target);
}

/** Resolve the current `process.platform` adapter dynamically on each call. */
// governs: B-0f0d402e, B-e5cfcea3, B-e66944f0
export function hostPlatformAdapter() {
  return createPlatformAdapter(process.platform);
}

/**
 * Resolve an explicit `{ adapter, platform }` option pair strictly without
 * treating falsy values as unset or ignoring contradictory selectors.
 */
// governs: B-4f4fdb6e, B-fb64c266, B-5128306f, B-8d4fc5be, B-8f1acf91, B-e66944f0
export function resolveAdapterOption(options = {}) {
  if (!options || typeof options !== "object" || Array.isArray(options)) {
    fail("invalid_value", "platform adapter options must be an object", { options });
  }
  const hasAdapter = Object.hasOwn(options, "adapter");
  const hasPlatform = Object.hasOwn(options, "platform");
  const adapterFromProp = hasAdapter ? resolvePlatformAdapter(options.adapter) : null;
  const adapterFromPlatform = hasPlatform ? createPlatformAdapter(options.platform) : null;
  if (adapterFromProp && adapterFromPlatform && adapterFromProp.hostPlatform !== adapterFromPlatform.hostPlatform) {
    fail("invalid_value", `conflicting adapter (${adapterFromProp.hostPlatform}) and platform (${adapterFromPlatform.hostPlatform})`, {
      adapter: adapterFromProp.hostPlatform,
      platform: adapterFromPlatform.hostPlatform,
    });
  }
  return adapterFromProp ?? adapterFromPlatform ?? hostPlatformAdapter();
}
