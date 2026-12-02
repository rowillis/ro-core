// Process designer: Rodney Willis
// governs: none
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
// governs: none
import { fileURLToPath } from "node:url";
// governs: none
import { fail } from "../lib/core.mjs";
// governs: none
import { hostPlatformAdapter, resolveAdapterOption } from "../lib/platform.mjs";

// A platform the profile cannot express exits PLATFORM_UNSUPPORTED rather
// than 125, so certify.sh names the Codex rung unreachable and tries the next
// one; every other refusal stays 125 and stops the round.
// governs: B-f5280d54
const PLATFORM_UNSUPPORTED = 3;
// governs: B-f5280d54, B-e66944f0
export class PlatformUnsupported extends Error {}

// governs: B-f5280d54, B-e66944f0
function resolvePermissionsAdapter(options = {}) {
  if (!options || typeof options !== "object" || Array.isArray(options)) {
    return resolveAdapterOption(options);
  }
  const hasExplicit = Object.hasOwn(options, "adapter") || Object.hasOwn(options, "platform");
  if (!hasExplicit) {
    try {
      return hostPlatformAdapter();
    } catch (error) {
      if (error?.code === "invalid_value") {
        const unsupportedHost = error.details?.target ?? error.details?.hostPlatform ?? "unknown";
        throw new PlatformUnsupported(`certifier_permissions_unsupported: the Codex review profile does not support platform ${unsupportedHost}`);
      }
      throw error;
    }
  }
  try {
    return resolveAdapterOption(options);
  } catch (error) {
    if (error?.code === "invalid_value" && typeof options.platform === "string" && options.platform.length > 0 && !Object.hasOwn(options, "adapter")) {
      throw new PlatformUnsupported(`certifier_permissions_unsupported: the Codex review profile does not support platform ${options.platform}`);
    }
    throw error;
  }
}

// governs: B-f5280d54, B-e66944f0
function resolveHookOption(options, name, fallback) {
  if (!Object.hasOwn(options, name) || options[name] === undefined) return fallback;
  if (typeof options[name] !== "function") {
    fail("invalid_value", `certify-permissions option ${name} must be a function`, { option: name, value: options[name] });
  }
  return options[name];
}

// The output is two lines consumed by bash, and one closed TOML table.
// governs: B-f5280d54, B-e66944f0
export function reviewPermissions(workspace, base, options = {}) {
  const adapter = resolvePermissionsAdapter(options);
  const realpath = resolveHookOption(options, "realpath", realpathSync);
  const mkdtemp = resolveHookOption(options, "mkdtemp", mkdtempSync);
  const rm = resolveHookOption(options, "rm", rmSync);
  if (!workspace || !base || /[\x00-\x1f\x7f]/.test(workspace + base)) {
    throw new Error("certifier_permissions_unsupported: expected workspace and scratch directory without control characters");
  }
  if (!adapter.supportsCodexReviewProfile()) {
    throw new PlatformUnsupported(`certifier_permissions_unsupported: the Codex review profile does not support platform ${adapter.hostPlatform}`);
  }
  const reviewed = realpath(workspace);
  const root = realpath(base);
  if (/[\x00-\x1f\x7f"\\]/.test(reviewed + root)) {
    throw new Error("certifier_permissions_unsupported: unsupported canonical path form");
  }
  if (adapter.insideRoots([reviewed], root)) throw new Error("certifier_permissions_unsupported: scratch base is inside reviewed repository");
  const scratch = realpath(mkdtemp(adapter.path.join(root, "gdd-certify-scratch-")));
  try {
    if (adapter.insideRoots([scratch], reviewed) || adapter.insideRoots([reviewed], scratch)) {
      throw new Error("certifier_permissions_unsupported: scratch overlaps reviewed repository");
    }
    const config = `permissions={gddreview={extends=":read-only",filesystem={${JSON.stringify(scratch)}="write",${JSON.stringify(reviewed)}="read"},network={enabled=true,allow_local_binding=true,domains={"127.0.0.1"="allow","localhost"="allow","::1"="allow"}}}}`;
    return `${scratch}\n${config}`;
  } catch (error) {
    rm(scratch, { recursive: true, force: true });
    throw error;
  }
}

// governs: B-f5280d54, B-e66944f0
function isCliEntry() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

// governs: B-f5280d54, B-e66944f0
if (isCliEntry()) {
  try {
    if (process.argv.length !== 4) {
      throw new Error("certifier_permissions_unsupported: expected workspace and scratch directory without control characters");
    }
    console.log(reviewPermissions(process.argv[2], process.argv[3]));
  } catch (error) {
    console.error(`certify-permissions: ${error.message}`);
    process.exitCode = error instanceof PlatformUnsupported ? PLATFORM_UNSUPPORTED : 125;
  }
}
